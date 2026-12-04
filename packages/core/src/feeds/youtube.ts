// YouTube items (SI-526): what the channel feed says, and what it leaves out.
//
// The channel feed (youtube.com/feeds/videos.xml) is free and has no quota, so polling uses it.
// It gives the title, link, description and a 480×360 thumbnail, and it links Shorts as
// youtube.com/shorts/<id>. It leaves out the duration, whether a video is a live stream, and the
// large thumbnail. Those come from the YouTube Data API when the instance has a key (one request
// per 50 videos, 1 quota unit), or else from the watch page of recent videos.
import type { Dispatcher } from 'undici';
import type { ItemMedia, VideoKind } from '../db/schema.ts';
import type { NewItem } from '../services/items.ts';
import { fetchDocument, youtubeDispatcher, type FetchDocumentOptions } from './http.ts';
import type { HostPool } from './pool.ts';

/** Without an API key, only videos this new are looked up on their watch page. */
export const WATCH_PAGE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
/** Without an API key, at most this many watch pages per fetch of a channel (about 1.5 MB each). */
export const WATCH_PAGES_PER_FETCH = 5;

const API_BATCH = 50;

/** What the feed doesn't say about a video. */
export interface VideoDetails {
	durationSeconds?: number;
	/** A live stream: running, upcoming, or over. */
	live?: boolean;
	thumbnail?: { url: string; width?: number; height?: number };
}

export interface YoutubeOptions {
	/** YouTube Data API key. Default: the YOUTUBE_API_KEY environment variable. */
	apiKey?: string | null;
	/** For tests: where the API and the watch pages are. */
	apiUrl?: string;
	watchUrl?: (videoId: string) => string;
	dispatcher?: Dispatcher;
	pool?: HostPool;
	now?: () => Date;
}

const VIDEO_ID = /^[\w-]{11}$/;

/** The video's ID, from the feed's guid (yt:video:<id>) or its link. */
export function videoIdOf(item: Pick<NewItem, 'guid' | 'url'>): string | undefined {
	const fromGuid = /^yt:video:([\w-]{11})$/.exec(item.guid)?.[1];
	if (fromGuid) return fromGuid;
	if (!item.url) return undefined;
	try {
		const url = new URL(item.url);
		if (!/(^|\.)youtube\.com$/.test(url.hostname)) return undefined;
		const id =
			url.searchParams.get('v') ?? /^\/(?:shorts|live)\/([\w-]{11})/.exec(url.pathname)?.[1];
		return id && VIDEO_ID.test(id) ? id : undefined;
	} catch {
		return undefined;
	}
}

/** The channel feed links Shorts as youtube.com/shorts/<id>. */
export function isShortUrl(url: string | null | undefined): boolean {
	return Boolean(url && /^https?:\/\/(?:www\.|m\.)?youtube\.com\/shorts\//.test(url));
}

/** "PT1H2M5S" → 3725. Undefined for anything else, and for "P0D" (an upcoming stream). */
export function parseIsoDuration(value: string | undefined): number | undefined {
	const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value ?? '');
	if (!match) return undefined;
	const [d = 0, h = 0, m = 0, s = 0] = match.slice(1).map((n) => Number(n ?? 0));
	const seconds = ((d * 24 + h) * 60 + m) * 60 + s;
	return seconds > 0 ? seconds : undefined;
}

/**
 * Applies what is known about each video to the new items of a YouTube source: whether it is a
 * Short (from its link), and the duration, live status and best thumbnail (looked up). A failed
 * lookup leaves the feed's data: the item still arrives, without a duration.
 */
export async function prepareVideos(
	items: NewItem[],
	options: YoutubeOptions = {}
): Promise<NewItem[]> {
	if (!items.length) return items;
	let details = new Map<string, VideoDetails>();
	try {
		details = await lookUpVideos(items, options);
	} catch (error) {
		console.warn('YouTube: video details unavailable', (error as Error)?.message ?? error);
	}
	return items.map((item) => applyDetails(item, details.get(videoIdOf(item) ?? '')));
}

function applyDetails(item: NewItem, details: VideoDetails | undefined): NewItem {
	const videoKind: VideoKind = details?.live ? 'live' : isShortUrl(item.url) ? 'short' : 'video';
	if (!details) return { ...item, videoKind };
	const media: ItemMedia[] = [...(item.media ?? [])];
	if (details.durationSeconds !== undefined && item.url) {
		media.unshift({ type: 'video', url: item.url, durationSeconds: details.durationSeconds });
	}
	return {
		...item,
		videoKind,
		imageUrl: details.thumbnail?.url ?? item.imageUrl,
		media: media.length ? media : null
	};
}

async function lookUpVideos(
	items: NewItem[],
	options: YoutubeOptions
): Promise<Map<string, VideoDetails>> {
	const apiKey = options.apiKey === undefined ? process.env.YOUTUBE_API_KEY : options.apiKey;
	const ids = [...new Set(items.map(videoIdOf).filter((id): id is string => Boolean(id)))];
	if (!ids.length) return new Map();
	if (apiKey) return fromApi(ids, apiKey, options);

	const now = (options.now?.() ?? new Date()).getTime();
	const recent = items
		.filter((item) => now - item.publishedAt.getTime() < WATCH_PAGE_MAX_AGE_MS)
		.map(videoIdOf)
		.filter((id): id is string => Boolean(id))
		.slice(0, WATCH_PAGES_PER_FETCH);
	const details = new Map<string, VideoDetails>();
	for (const id of recent) {
		const found = await fromWatchPage(id, options).catch(() => undefined);
		if (found) details.set(id, found);
	}
	return details;
}

interface ApiVideo {
	id: string;
	snippet?: {
		liveBroadcastContent?: string;
		thumbnails?: Record<string, { url: string; width?: number; height?: number } | undefined>;
	};
	contentDetails?: { duration?: string };
	liveStreamingDetails?: object;
}

const THUMBNAIL_SIZES = ['maxres', 'standard', 'high', 'medium', 'default'];

/** Details of up to 50 videos per request from the YouTube Data API (videos.list, 1 unit). */
async function fromApi(ids: string[], apiKey: string, options: YoutubeOptions) {
	const details = new Map<string, VideoDetails>();
	for (let i = 0; i < ids.length; i += API_BATCH) {
		const url = new URL(options.apiUrl ?? 'https://www.googleapis.com/youtube/v3/videos');
		url.searchParams.set('part', 'snippet,contentDetails,liveStreamingDetails');
		url.searchParams.set('id', ids.slice(i, i + API_BATCH).join(','));
		url.searchParams.set(
			'fields',
			'items(id,snippet(liveBroadcastContent,thumbnails),contentDetails/duration,liveStreamingDetails/scheduledStartTime)'
		);
		url.searchParams.set('key', apiKey);
		const document = await fetchVia(url.href, options, { accept: 'application/json' });
		const videos = (JSON.parse(document) as { items?: ApiVideo[] }).items ?? [];
		for (const video of videos) {
			const thumbnails = video.snippet?.thumbnails ?? {};
			const best = THUMBNAIL_SIZES.map((size) => thumbnails[size]).find((t) => t?.url);
			details.set(video.id, {
				durationSeconds: parseIsoDuration(video.contentDetails?.duration),
				live:
					Boolean(video.liveStreamingDetails) ||
					['live', 'upcoming'].includes(video.snippet?.liveBroadcastContent ?? ''),
				thumbnail: best && { url: best.url, width: best.width, height: best.height }
			});
		}
	}
	return details;
}

/**
 * Details from a video's watch page. YouTube sends visitors from the EU to a consent page
 * first; the SOCS cookie says the choice was made (only the necessary cookies).
 */
async function fromWatchPage(id: string, options: YoutubeOptions): Promise<VideoDetails> {
	const url = options.watchUrl?.(id) ?? `https://www.youtube.com/watch?v=${id}`;
	const html = await fetchVia(url, options, {
		accept: 'text/html',
		'accept-language': 'en',
		cookie: 'SOCS=CAI'
	});
	return parseWatchPage(html, id);
}

/** Reads a watch page. Throws when it isn't the page of that video (a consent or bot check). */
export function parseWatchPage(html: string, id: string): VideoDetails {
	if (!html.includes(`"videoId":"${id}"`)) throw new Error(`Not the watch page of ${id}`);
	const seconds = /"lengthSeconds":"(\d+)"/.exec(html)?.[1];
	const image = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
	return {
		durationSeconds: seconds && Number(seconds) > 0 ? Number(seconds) : undefined,
		live: /"isLiveContent":true/.test(html) || /"isUpcoming":true/.test(html),
		// Shorts get a signed variant (?sqp=…&rs=…); the plain image under the same name lasts.
		thumbnail: image ? { url: image.replace(/&amp;/g, '&').replace(/\?.*$/, '') } : undefined
	};
}

async function fetchVia(url: string, options: YoutubeOptions, headers: Record<string, string>) {
	const request = () => {
		const fetchOptions: FetchDocumentOptions = {
			headers,
			dispatcher: options.dispatcher ?? youtubeDispatcher()
		};
		return fetchDocument(url, fetchOptions);
	};
	const document = await (options.pool ? options.pool.run(url, request) : request());
	if (document.status !== 'ok') throw new Error(`No content from ${new URL(url).host}`);
	return document.body;
}
