// The local image cache (SI-527): item images are downloaded once, resized and re-encoded as
// WebP, and served from this machine. The stream stays fast, the original sites see no
// hotlinking, and readers' addresses don't reach them.
import { createHash } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import type { Dispatcher } from 'undici';
import { fetchDocument } from '../feeds/http.ts';
import type { HostPool } from '../feeds/pool.ts';

export interface ImageCacheSettings {
	/** Where the files go. Default: `images/` next to the database. */
	dir: string;
	/** Largest size of the cache. Cleanup deletes the least recently used images beyond it. */
	maxBytes: number;
}

/** Width of cached images: a card is at most ~700 px wide, so this is sharp on 2× screens. */
export const IMAGE_WIDTH = 1200;
/** Largest download accepted. */
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;
/** Images smaller than this on either side are icons or trackers, not pictures. */
const MIN_SIDE = 100;
/** A failed download isn't tried again for this long. */
export const RETRY_FAILED_AFTER_MS = 24 * 60 * 60 * 1000;
/** A cached image's time is refreshed at most this often when it is read (for cleanup). */
const TOUCH_AFTER_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_MB = 2048;

/**
 * The cache settings: IMAGE_CACHE_DIR (default `images/` next to the database) and
 * IMAGE_CACHE_MAX_MB (default 2048).
 */
export function imageCacheSettings(databasePath: string): ImageCacheSettings {
	const mb = Number(process.env.IMAGE_CACHE_MAX_MB);
	return {
		dir: process.env.IMAGE_CACHE_DIR || join(dirname(databasePath), 'images'),
		maxBytes: (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_MB) * 1024 * 1024
	};
}

export interface CachedImageOptions {
	dispatcher?: Dispatcher;
	pool?: HostPool;
	now?: () => Date;
}

const keyOf = (url: string) => createHash('sha256').update(url).digest('hex').slice(0, 40);

/** Where an image's file lives: two levels of folders keep each one small. */
function pathsOf(dir: string, url: string) {
	const key = keyOf(url);
	const base = join(dir, key.slice(0, 2), key);
	return { file: `${base}.webp`, failed: `${base}.fail` };
}

// Downloads in progress, so a page full of cards asks for each image once.
const pending = new Map<string, Promise<string | null>>();

/**
 * The path of the cached WebP for an image URL, downloading and resizing it on first use.
 * Null when the image can't be had (gone, not an image, too small); that answer is kept a day.
 */
export async function cachedImage(
	url: string,
	settings: Pick<ImageCacheSettings, 'dir'>,
	options: CachedImageOptions = {}
): Promise<string | null> {
	const now = options.now?.() ?? new Date();
	const { file, failed } = pathsOf(settings.dir, url);

	const existing = await stat(file).catch(() => undefined);
	if (existing) {
		if (now.getTime() - existing.mtimeMs > TOUCH_AFTER_MS) {
			await utimes(file, now, now).catch(() => undefined);
		}
		return file;
	}
	const failure = await stat(failed).catch(() => undefined);
	if (failure && now.getTime() - failure.mtimeMs < RETRY_FAILED_AFTER_MS) return null;

	const running = pending.get(file);
	if (running) return running;
	const job = download(url, file, failed, options).finally(() => pending.delete(file));
	pending.set(file, job);
	return job;
}

async function download(
	url: string,
	file: string,
	failed: string,
	options: CachedImageOptions
): Promise<string | null> {
	await mkdir(dirname(file), { recursive: true });
	try {
		const request = () =>
			fetchDocument(url, {
				dispatcher: options.dispatcher,
				maxBytes: MAX_DOWNLOAD_BYTES,
				headers: { accept: 'image/avif,image/webp,image/*;q=0.8' }
			});
		const response = await (options.pool ? options.pool.run(url, request) : request());
		if (response.status !== 'ok' || !response.bytes.byteLength) throw new Error('No image');

		await writeWebp(response.bytes, file);
		await rm(failed, { force: true });
		return file;
	} catch {
		await writeFile(failed, '').catch(() => undefined);
		return null;
	}
}

/**
 * Reads an image, checks it is a picture (at least 100 px on a side), and writes it to `file`
 * as an upright WebP at most 1200 px wide. Throws for anything that isn't.
 */
async function writeWebp(bytes: Uint8Array, file: string): Promise<void> {
	// sharp reads the bytes, so a wrong Content-Type doesn't matter; a non-image throws.
	const image = sharp(bytes, { limitInputPixels: 80_000_000, animated: false });
	const { width = 0, height = 0 } = await image.metadata();
	if (width < MIN_SIDE || height < MIN_SIDE) throw new Error('Too small to be a picture');
	const webp = await image
		.rotate()
		.resize({ width: IMAGE_WIDTH, withoutEnlargement: true })
		.webp({ quality: 72 })
		.toBuffer();
	await mkdir(dirname(file), { recursive: true });
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, webp);
	await rename(temporary, file);
}

/** The cache key of a page's screenshot (SI-543): never the same as an image URL's. */
const screenshotKey = (pageUrl: string) => `screenshot:${pageUrl}`;

/**
 * Stores a screenshot of a page (SI-543) in the cache, next to the downloaded images, so the
 * same size limit and cleanup cover it. Returns the file's path.
 */
export async function storeScreenshot(
	pageUrl: string,
	bytes: Uint8Array,
	settings: Pick<ImageCacheSettings, 'dir'>
): Promise<string> {
	const { file } = pathsOf(settings.dir, screenshotKey(pageUrl));
	await writeWebp(bytes, file);
	return file;
}

/**
 * The cached screenshot of a page, or null when there is none (never taken, or deleted by the
 * cleanup). Reading it counts as using it, as for images.
 */
export async function cachedScreenshot(
	pageUrl: string,
	settings: Pick<ImageCacheSettings, 'dir'>,
	now = new Date()
): Promise<string | null> {
	const { file } = pathsOf(settings.dir, screenshotKey(pageUrl));
	const existing = await stat(file).catch(() => undefined);
	if (!existing) return null;
	if (now.getTime() - existing.mtimeMs > TOUCH_AFTER_MS) {
		await utimes(file, now, now).catch(() => undefined);
	}
	return file;
}

export interface PruneResult {
	/** Images deleted to stay under the size limit. */
	deleted: number;
	/** Size of the cache afterwards, in bytes. */
	bytes: number;
}

/**
 * Keeps the cache under its size limit: when it is larger, the least recently used images go
 * until it is at 90 % of the limit. Failure markers older than a day go too.
 */
export async function pruneImageCache(
	settings: ImageCacheSettings,
	now = new Date()
): Promise<PruneResult> {
	const files: Array<{ path: string; size: number; used: number }> = [];
	const folders = await readdir(settings.dir).catch(() => [] as string[]);
	for (const folder of folders) {
		const names = await readdir(join(settings.dir, folder)).catch(() => [] as string[]);
		for (const name of names) {
			const path = join(settings.dir, folder, name);
			const info = await stat(path).catch(() => undefined);
			if (!info?.isFile()) continue;
			if (name.endsWith('.webp')) {
				files.push({ path, size: info.size, used: info.mtimeMs });
			} else if (now.getTime() - info.mtimeMs > RETRY_FAILED_AFTER_MS) {
				// Old failure markers, and temporary files of a crashed download.
				await rm(path, { force: true });
			}
		}
	}

	let bytes = files.reduce((sum, f) => sum + f.size, 0);
	let deleted = 0;
	if (bytes > settings.maxBytes) {
		const target = settings.maxBytes * 0.9;
		for (const f of files.sort((a, b) => a.used - b.used)) {
			if (bytes <= target) break;
			await rm(f.path, { force: true });
			bytes -= f.size;
			deleted++;
		}
	}
	return { deleted, bytes };
}
