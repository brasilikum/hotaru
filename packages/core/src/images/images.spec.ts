import { mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { firstContentImage } from '../feeds/normalize.ts';
import { addPageImages, pageImage, PAGE_IMAGE_LOOKUPS_PER_FETCH } from '../feeds/page-image.ts';
import { parseFeedDocument } from '../feeds/parse.ts';
import { testServer } from '../feeds/test-server.ts';
import type { NewItem } from '../services/items.ts';
import { cachedImage, IMAGE_WIDTH, pruneImageCache, RETRY_FAILED_AFTER_MS } from './cache.ts';

const png = (width: number, height: number) =>
	sharp({ create: { width, height, channels: 3, background: '#e08a2c' } })
		.png()
		.toBuffer();

let big: Buffer;
let tiny: Buffer;
let pages: Record<string, string> = {};
let server: Awaited<ReturnType<typeof testServer>>;

beforeAll(async () => {
	big = await png(2400, 1600);
	tiny = await png(1, 1);
	server = await testServer({
		'/big.png': (_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end(big),
		// A wrong Content-Type: the bytes decide.
		'/mislabeled': (_req, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end(big),
		'/tiny.png': (_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end(tiny),
		'/not-an-image': (_req, res) =>
			res.writeHead(200, { 'content-type': 'image/png' }).end('<html>'),
		'/page': (req, res) => {
			const html = pages[new URL(req.url!, 'http://x').searchParams.get('p') ?? ''];
			if (!html) return res.writeHead(404).end();
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
		}
	});
});
afterAll(() => server.close());

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'hotaru-images-'));
	pages = {};
	return () => rm(dir, { recursive: true, force: true });
});

const options = { dispatcher: unrestrictedDispatcher() };

describe('image from the content', () => {
	it('takes the first large picture, not trackers, emoji or icons', () => {
		expect(
			firstContentImage(
				'<p><img src="https://feeds.feedburner.com/~r/x/~4/abc" width="1" height="1">' +
					'<img src="https://s.w.org/images/core/emoji/15.0/72x72/1f600.png">' +
					'<img src="https://example.test/icon.png" width="32" height="32">' +
					'<img src="https://example.test/logo.svg">' +
					'<img src="https://example.test/photo.jpg" width="800">' +
					'<img src="https://example.test/second.jpg"></p>'
			)
		).toBe('https://example.test/photo.jpg');
		expect(firstContentImage('<p>No pictures</p>')).toBeUndefined();
		expect(firstContentImage(null)).toBeUndefined();
	});

	it('is the item image when the feed has no media', () => {
		const feed = parseFeedDocument(
			`<?xml version="1.0"?><rss version="2.0"><channel><title>T</title>
			<item><guid>a</guid><title>With media</title><link>https://example.test/a</link>
				<enclosure url="https://example.test/cover.jpg" type="image/jpeg"/>
				<description>&lt;img src="https://example.test/inline-a.jpg"&gt;</description></item>
			<item><guid>b</guid><title>Content only</title><link>https://example.test/b</link>
				<description>&lt;p&gt;Text&lt;img src="/inline-b.jpg"&gt;&lt;/p&gt;</description></item>
			</channel></rss>`,
			{ feedUrl: 'https://example.test/feed', fetchedAt: new Date() }
		);
		expect(feed.items.map((i) => i.imageUrl)).toEqual([
			'https://example.test/cover.jpg',
			'https://example.test/inline-b.jpg'
		]);
	});
});

describe('image from the page', () => {
	it('reads Open Graph, then Twitter card, then image_src, relative to the page', () => {
		const url = 'https://example.test/post/1';
		expect(
			pageImage(
				'<head><meta name="twitter:image" content="/tw.jpg"><meta property="og:image" content="/og.jpg?a=1&amp;b=2"></head>',
				url
			)
		).toBe('https://example.test/og.jpg?a=1&b=2');
		expect(pageImage('<head><meta name="twitter:image:src" content="tw.jpg"></head>', url)).toBe(
			'https://example.test/post/tw.jpg'
		);
		expect(pageImage('<link rel="image_src" href="https://cdn.test/i.png">', url)).toBe(
			'https://cdn.test/i.png'
		);
		// Only the head counts: an og:image in the body is someone's embedded snippet.
		expect(
			pageImage('<body><meta property="og:image" content="/x.jpg"></body>', url)
		).toBeUndefined();
	});

	it('looks up the newest recent items without an image, a few per fetch', async () => {
		const now = new Date('2026-11-13T12:00:00Z');
		const item = (n: number, extra: Partial<NewItem> = {}): NewItem => ({
			guid: String(n),
			url: server.url(`/page?p=${n}`),
			title: `Item ${n}`,
			publishedAt: new Date(now.getTime() - n * 3_600_000),
			...extra
		});
		for (let n = 0; n < 20; n++) {
			pages[n] = `<html><head><meta property="og:image" content="/og-${n}.jpg"></head></html>`;
		}
		const items = [
			item(0, { imageUrl: 'https://example.test/own.jpg' }),
			...Array.from({ length: 12 }, (_, i) => item(i + 1)),
			item(19, { publishedAt: new Date(now.getTime() - 30 * 86_400_000) })
		];

		const result = await addPageImages(items, { ...options, now: () => now });
		expect(result[0]!.imageUrl).toBe('https://example.test/own.jpg');
		const lookedUp = result.filter((i) => i.imageUrl?.includes('/og-'));
		expect(lookedUp).toHaveLength(PAGE_IMAGE_LOOKUPS_PER_FETCH);
		// The newest ones.
		expect(lookedUp.map((i) => i.guid)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
		expect(lookedUp[0]!.imageUrl).toBe(server.url('/og-1.jpg'));
		expect(result.at(-1)!.imageUrl).toBeUndefined();
	});
});

describe('image cache', () => {
	it('downloads once, resizes to WebP, and serves the file afterwards', async () => {
		const file = await cachedImage(server.url('/big.png'), { dir }, options);
		expect(file).toMatch(/\.webp$/);
		const meta = await sharp(file!).metadata();
		expect(meta).toMatchObject({ format: 'webp', width: IMAGE_WIDTH, height: 800 });

		const hits = server.hits['/big.png'];
		expect(await cachedImage(server.url('/big.png'), { dir }, options)).toBe(file);
		expect(server.hits['/big.png']).toBe(hits);

		// Several requests at once download it once.
		const url = server.url('/mislabeled');
		const files = await Promise.all([1, 2, 3].map(() => cachedImage(url, { dir }, options)));
		expect(new Set(files).size).toBe(1);
		expect(server.hits['/mislabeled']).toBe(1);
	});

	it('remembers failures for a day: tiny images, non-images, missing ones', async () => {
		const now = new Date('2026-11-13T12:00:00Z');
		for (const path of ['/tiny.png', '/not-an-image', '/missing.png']) {
			expect(
				await cachedImage(server.url(path), { dir }, { ...options, now: () => now })
			).toBeNull();
		}
		// The failure markers carry the file system's time: set it to the test's clock, so the day
		// is measured from `now` on any date the test runs.
		const markers = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith('.fail'));
		expect(markers).toHaveLength(3);
		for (const marker of markers) await utimes(join(dir, marker), now, now);
		const tries = server.hits['/tiny.png'] ?? 0;
		expect(
			await cachedImage(server.url('/tiny.png'), { dir }, { ...options, now: () => now })
		).toBeNull();
		expect(server.hits['/tiny.png']).toBe(tries);

		// Still remembered just before the day is over.
		const almost = new Date(now.getTime() + RETRY_FAILED_AFTER_MS - 60_000);
		await cachedImage(server.url('/tiny.png'), { dir }, { ...options, now: () => almost });
		expect(server.hits['/tiny.png']).toBe(tries);

		const later = new Date(now.getTime() + RETRY_FAILED_AFTER_MS + 60_000);
		await cachedImage(server.url('/tiny.png'), { dir }, { ...options, now: () => later });
		expect(server.hits['/tiny.png']).toBe(tries + 1);
	});

	it('cleans up the least recently used images beyond the size limit', async () => {
		const files: string[] = [];
		for (let n = 0; n < 4; n++) {
			files.push((await cachedImage(server.url(`/big.png?v=${n}`), { dir }, options))!);
		}
		// Oldest use first: file 0 an hour ago, file 3 just now.
		for (const [n, file] of files.entries()) {
			const used = new Date(Date.now() - (4 - n) * 3_600_000);
			await utimes(file, used, used);
		}
		const size = (await stat(files[0]!)).size;
		// A failure marker; cleanup two days later removes it.
		await writeFile(join(dir, files[0]!.split('/').at(-2)!, 'stale.fail'), '');

		const result = await pruneImageCache(
			{ dir, maxBytes: size * 2.5 },
			new Date(Date.now() + 2 * RETRY_FAILED_AFTER_MS)
		);
		expect(result.deleted).toBe(2);
		const left = (
			await Promise.all(
				files.map((f) =>
					stat(f).then(
						() => f,
						() => null
					)
				)
			)
		).filter(Boolean);
		expect(left).toEqual([files[2], files[3]]);
		const names = (await readdir(dir, { recursive: true })).map(String);
		expect(names.some((n) => n.endsWith('.fail'))).toBe(false);

		expect(await pruneImageCache({ dir, maxBytes: size * 10 })).toMatchObject({ deleted: 0 });
	});
});
