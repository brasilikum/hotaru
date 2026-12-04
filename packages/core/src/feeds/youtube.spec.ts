import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items } from '../db/schema.ts';
import { subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { unrestrictedDispatcher } from './http.ts';
import { HostPool } from './pool.ts';
import { refreshSource, type RefreshOptions } from './refresh.ts';
import { testServer } from './test-server.ts';
import {
	isShortUrl,
	parseIsoDuration,
	parseWatchPage,
	prepareVideos,
	videoIdOf,
	WATCH_PAGES_PER_FETCH
} from './youtube.ts';

const NOW = new Date('2026-11-13T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

/** A channel feed as YouTube serves it: Shorts are linked as /shorts/<id>. */
function channelFeed(videos: Array<{ id: string; short?: boolean; published?: string }>) {
	return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <title>Test Channel</title>
 <link rel="alternate" href="https://www.youtube.com/channel/UCtest00000000000000000a"/>
 ${videos
		.map(
			(v) => `<entry>
  <id>yt:video:${v.id}</id>
  <yt:videoId>${v.id}</yt:videoId>
  <title>Video ${v.id}</title>
  <link rel="alternate" href="https://www.youtube.com/${v.short ? `shorts/${v.id}` : `watch?v=${v.id}`}"/>
  <author><name>Test Channel</name></author>
  <published>${v.published ?? hoursAgo(1)}</published>
  <media:group>
   <media:thumbnail url="https://i1.ytimg.com/vi/${v.id}/hqdefault.jpg" width="480" height="360"/>
   <media:description>About ${v.id}</media:description>
  </media:group>
 </entry>`
		)
		.join('\n')}
</feed>`;
}

let feed = '';
let apiRequests: URL[] = [];
let api: Record<string, object> = {};
let watchPages: Record<string, string> = {};
let server: Awaited<ReturnType<typeof testServer>>;

beforeAll(async () => {
	server = await testServer({
		'/feed': (_req, res) =>
			res.writeHead(200, { 'content-type': 'application/atom+xml' }).end(feed),
		'/api': (req, res) => {
			const url = new URL(req.url!, 'http://x');
			apiRequests.push(url);
			const ids = url.searchParams.get('id')!.split(',');
			res
				.writeHead(200, { 'content-type': 'application/json' })
				.end(
					JSON.stringify({ items: ids.filter((id) => api[id]).map((id) => ({ id, ...api[id] })) })
				);
		},
		'/watch': (req, res) => {
			const id = new URL(req.url!, 'http://x').searchParams.get('v')!;
			const page = watchPages[id];
			if (!page) return res.writeHead(404).end();
			res.writeHead(200, { 'content-type': 'text/html' }).end(page);
		}
	});
});
afterAll(() => server.close());

let db: Db;
let user: string;
beforeEach(() => {
	({ db } = testDb());
	user = createUser(db, 'alice');
	apiRequests = [];
	api = {};
	watchPages = {};
});

const options = (youtube: RefreshOptions['youtube'] = {}): RefreshOptions => ({
	pool: new HostPool(),
	dispatcher: unrestrictedDispatcher(),
	now: () => NOW,
	youtube: {
		apiUrl: server.url('/api'),
		watchUrl: (id) => server.url(`/watch?v=${id}`),
		...youtube
	}
});

const channel = () =>
	subscribe(db, user, { type: 'youtube', url: server.url('/feed'), title: 'Test Channel' }).source;

const stored = () =>
	db
		.select({
			guid: items.guid,
			videoKind: items.videoKind,
			imageUrl: items.imageUrl,
			media: items.media
		})
		.from(items)
		.all()
		.sort((a, b) => a.guid.localeCompare(b.guid));

const watchPage = (id: string, extra: string) =>
	`<html><head><meta property="og:image" content="https://i.ytimg.com/vi/${id}/maxresdefault.jpg"></head><body><script>var data = {"videoDetails":{"videoId":"${id}",${extra}}};</script></body></html>`;

describe('YouTube items', () => {
	it('tells video IDs, Shorts and durations from what the feed gives', () => {
		expect(videoIdOf({ guid: 'yt:video:abcdefghijk' })).toBe('abcdefghijk');
		expect(videoIdOf({ guid: 'x', url: 'https://www.youtube.com/watch?v=abcdefghijk&t=1' })).toBe(
			'abcdefghijk'
		);
		expect(videoIdOf({ guid: 'x', url: 'https://www.youtube.com/shorts/abcdefghijk' })).toBe(
			'abcdefghijk'
		);
		expect(
			videoIdOf({ guid: 'x', url: 'https://example.com/watch?v=abcdefghijk' })
		).toBeUndefined();

		expect(isShortUrl('https://www.youtube.com/shorts/abcdefghijk')).toBe(true);
		expect(isShortUrl('https://www.youtube.com/watch?v=abcdefghijk')).toBe(false);

		expect(parseIsoDuration('PT1H2M5S')).toBe(3725);
		expect(parseIsoDuration('PT45S')).toBe(45);
		expect(parseIsoDuration('P1DT1S')).toBe(86_401);
		expect(parseIsoDuration('P0D')).toBeUndefined();
		expect(parseIsoDuration('garbage')).toBeUndefined();
	});

	it('reads a watch page, and refuses a page that is about something else', () => {
		const id = 'abcdefghijk';
		expect(
			parseWatchPage(watchPage(id, '"lengthSeconds":"754","isLiveContent":false'), id)
		).toEqual({
			durationSeconds: 754,
			live: false,
			thumbnail: { url: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg` }
		});
		expect(
			parseWatchPage(watchPage(id, '"lengthSeconds":"0","isLiveContent":true'), id)
		).toMatchObject({ durationSeconds: undefined, live: true });
		// A Short's signed image variant becomes the plain image.
		const short = watchPage(id, '"lengthSeconds":"41"').replace(
			'maxresdefault.jpg',
			'maxresdefault.jpg?sqp=-oay&amp;rs=AOn4'
		);
		expect(parseWatchPage(short, id).thumbnail).toEqual({
			url: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`
		});
		// A consent or bot-check page has no video data.
		expect(() => parseWatchPage('<html>Before you continue</html>', id)).toThrow();
	});

	it('stores Shorts, live streams, durations and the large thumbnail from the Data API', async () => {
		feed = channelFeed([
			{ id: 'video000001' },
			{ id: 'short000001', short: true },
			{ id: 'stream00001' }
		]);
		api = {
			video000001: {
				snippet: {
					liveBroadcastContent: 'none',
					thumbnails: {
						high: { url: 'https://i.ytimg.com/vi/video000001/hqdefault.jpg', width: 480 },
						maxres: { url: 'https://i.ytimg.com/vi/video000001/maxresdefault.jpg', width: 1280 }
					}
				},
				contentDetails: { duration: 'PT12M34S' }
			},
			short000001: {
				snippet: { liveBroadcastContent: 'none', thumbnails: {} },
				contentDetails: { duration: 'PT41S' }
			},
			stream00001: {
				snippet: { liveBroadcastContent: 'upcoming', thumbnails: {} },
				contentDetails: { duration: 'P0D' },
				liveStreamingDetails: { scheduledStartTime: hoursAgo(-2) }
			}
		};

		const result = await refreshSource(db, channel().id, options({ apiKey: 'test-key' }));
		expect(result).toMatchObject({ outcome: 'updated', newItems: 3 });

		// One request for all three videos, with the key.
		expect(apiRequests).toHaveLength(1);
		expect(apiRequests[0]!.searchParams.get('key')).toBe('test-key');

		const [short, stream, video] = stored();
		expect(video).toMatchObject({
			videoKind: 'video',
			imageUrl: 'https://i.ytimg.com/vi/video000001/maxresdefault.jpg'
		});
		expect(video!.media?.[0]).toEqual({
			type: 'video',
			url: 'https://www.youtube.com/watch?v=video000001',
			durationSeconds: 754
		});
		expect(short).toMatchObject({ videoKind: 'short' });
		expect(short!.media?.[0]).toMatchObject({ durationSeconds: 41 });
		// The feed's thumbnail stays when the API has none.
		expect(short!.imageUrl).toBe('https://i1.ytimg.com/vi/short000001/hqdefault.jpg');
		expect(stream).toMatchObject({ videoKind: 'live' });
		expect((stream!.media ?? []).some((m) => m.durationSeconds)).toBe(false);

		// A refetch asks nothing for videos it already has.
		feed = channelFeed([{ id: 'video000001' }, { id: 'video000002' }]);
		api.video000002 = { snippet: {}, contentDetails: { duration: 'PT1M' } };
		await refreshSource(db, channel().id, options({ apiKey: 'test-key' }));
		expect(apiRequests).toHaveLength(2);
		expect(apiRequests[1]!.searchParams.get('id')).toBe('video000002');
	});

	it('without a key, reads the watch pages of a few recent videos only', async () => {
		const recent = Array.from({ length: WATCH_PAGES_PER_FETCH + 2 }, (_, i) => ({
			id: `recent${String(i).padStart(5, '0')}`
		}));
		feed = channelFeed([...recent, { id: 'oldvideo001', published: hoursAgo(24 * 10) }]);
		for (const { id } of [...recent, { id: 'oldvideo001' }]) {
			watchPages[id] = watchPage(id, '"lengthSeconds":"300","isLiveContent":false');
		}

		await refreshSource(db, channel().id, options({ apiKey: null }));
		expect(apiRequests).toHaveLength(0);
		const withDuration = stored().filter((i) => i.media?.some((m) => m.durationSeconds === 300));
		expect(withDuration).toHaveLength(WATCH_PAGES_PER_FETCH);
		expect(withDuration.every((i) => i.guid.startsWith('yt:video:recent'))).toBe(true);
		// Every item arrives, with or without details, and is classified.
		expect(stored()).toHaveLength(recent.length + 1);
		expect(stored().every((i) => i.videoKind === 'video')).toBe(true);
	});

	it('still stores the videos when the lookup fails', async () => {
		feed = channelFeed([{ id: 'video000001' }, { id: 'short000001', short: true }]);
		const failing = await prepareVideos(
			[
				{
					guid: 'yt:video:video000001',
					url: 'https://www.youtube.com/watch?v=video000001',
					title: 'x',
					publishedAt: NOW
				}
			],
			{ apiKey: 'k', apiUrl: server.url('/missing'), dispatcher: unrestrictedDispatcher() }
		);
		expect(failing).toMatchObject([{ videoKind: 'video', guid: 'yt:video:video000001' }]);

		const result = await refreshSource(
			db,
			channel().id,
			options({ apiKey: 'k', apiUrl: server.url('/missing') })
		);
		expect(result).toMatchObject({ outcome: 'updated', newItems: 2 });
		// Sorted by guid: short… before video….
		expect(stored().map((i) => i.videoKind)).toEqual(['short', 'video']);
	});
});
