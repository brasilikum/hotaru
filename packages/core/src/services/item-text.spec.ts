import { eq } from 'drizzle-orm';
import { createServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, itemPipelineSteps, sources } from '../db/schema.ts';
import { unrestrictedDispatcher, YOUTUBE_PROXY_URL_ERROR } from '../feeds/http.ts';
import { clearRobotsCache, parseRobots, robotsAllow, robotsVerdict } from '../feeds/robots.ts';
import { testServer } from '../feeds/test-server.ts';
import {
	fetchTranscript,
	parseTimedText,
	pickTrack,
	spokenLanguage,
	TranscriptError
} from '../feeds/transcript.ts';
import { Pipeline } from '../pipeline/pipeline.ts';
import { extractStage } from '../pipeline/stages/extract.ts';
import { ensurePipelineEnabledSince } from '../pipeline/store.ts';
import { loadFullArticle } from './full-article.ts';
import { extractionFailures, extractItemText, readingMinutes } from './item-text.ts';
import { addItems } from './items.ts';
import { pruneItemContent } from './retention.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

const paragraph = (n: number) =>
	`<p>Paragraph ${n} of the article. Fireflies flash to find each other in the dark, and each species keeps its own rhythm. The light is cold: nearly all of the energy becomes light.</p>`;

const article = `<!doctype html><html><head><title>Fireflies</title></head><body>
	<nav><a href="/">Home</a></nav>
	<article><h1>Fireflies</h1>${Array.from({ length: 12 }, (_, i) => paragraph(i + 1)).join('')}</article>
</body></html>`;

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
	const html = (body: string) => (_req: unknown, res: import('node:http').ServerResponse) =>
		res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
	server = await testServer({
		'/robots.txt': (_req, res) =>
			res
				.writeHead(200, { 'content-type': 'text/plain' })
				.end('User-agent: *\nDisallow: /private/\n'),
		'/article': html(article),
		'/private/article': html(article),
		'/paywall': html('<html><body><p>Subscribe to read this article.</p></body></html>')
	});
});
afterAll(() => server.close());

let db: Db;
let alice: string;
let pipeline: Pipeline | undefined;

beforeEach(async () => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	clearRobotsCache();
	await pipeline?.close();
	pipeline = undefined;
});

const NOW = new Date('2026-11-14T12:00:00Z');
const options = { dispatcher: unrestrictedDispatcher(), now: () => NOW };
const robotsOptions = { dispatcher: options.dispatcher };

/** An item of a new source for Alice. Returns its ID. */
function item(
	fields: { url?: string; content?: string; guid?: string },
	type: 'rss' | 'youtube' = 'rss',
	feed = 'https://example.test/feed'
): string {
	const { source } = subscribe(db, alice, { type: 'rss', url: feed });
	if (type === 'youtube') db.update(sources).set({ type }).where(eq(sources.id, source.id)).run();
	const guid = fields.guid ?? crypto.randomUUID();
	addItems(db, source.id, [
		{ guid, title: 'An item', url: fields.url, content: fields.content, publishedAt: NOW }
	]);
	return db.select({ id: items.id }).from(items).where(eq(items.guid, guid)).get()!.id;
}

const row = (id: string) => db.select().from(items).where(eq(items.id, id)).get()!;

/** A fake YouTube: the player API lists `tracks`, each track's URL answers `xml`. */
function fakeYoutube(tracks: object[] | undefined, xml = '', status = 'OK') {
	const calls: string[] = [];
	const fetch = (async (url: string) => {
		calls.push(String(url));
		if (String(url).includes('/player'))
			return Response.json({
				playabilityStatus: { status, reason: status === 'OK' ? undefined : 'Sign in to confirm' },
				captions: tracks && { playerCaptionsTracklistRenderer: { captionTracks: tracks } }
			});
		return new Response(xml);
	}) as typeof globalThis.fetch;
	return { fetch, calls, playerUrl: 'https://youtube.test/player' };
}

const timedText = `<?xml version="1.0" encoding="utf-8" ?><transcript><text start="1.2" dur="2">We&amp;#39;re here,</text><text start="3" dur="2">in front of
the elephants &amp;amp; more</text></transcript>`;

describe('transcripts', () => {
	it('reads timed text, with YouTube’s double-escaped entities', () => {
		expect(parseTimedText(timedText)).toBe("We're here, in front of the elephants & more");
	});

	it('keeps a caption’s own angle brackets, and survives a broken character reference', () => {
		expect(
			parseTimedText(
				'<transcript><text start="1"><font color="#fff">x &amp;lt; y and z &amp;gt; w</font></text></transcript>'
			)
		).toBe('x < y and z > w');
		expect(parseTimedText('<text>a &amp;#99999999; b</text>')).toBe('a &#99999999; b');
	});

	it('fails a slow YouTube as a transcript failure, but passes a stopping stage on', async () => {
		const hanging = (async (_url: string, init: RequestInit) =>
			new Promise((_, reject) =>
				init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
			)) as typeof globalThis.fetch;
		const stopped = new AbortController();
		const stopping = fetchTranscript('x', { fetch: hanging, signal: stopped.signal });
		stopped.abort(new Error('closing'));
		await expect(stopping).rejects.toThrow('closing');

		const slow = (async () => {
			throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
		}) as typeof globalThis.fetch;
		await expect(fetchTranscript('x', { fetch: slow })).rejects.toBeInstanceOf(TranscriptError);
	});

	it('asks YouTube through YOUTUBE_PROXY_URL when it is set', async () => {
		// A plain HTTP proxy: it gets the target's full address and answers for it.
		const seen: string[] = [];
		const proxy = createServer((request, response) => {
			seen.push(request.url ?? '');
			response.setHeader('content-type', 'application/json');
			response.end(
				JSON.stringify({ playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'x' } })
			);
		});
		await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
		const { port } = proxy.address() as AddressInfo;
		vi.stubEnv('YOUTUBE_PROXY_URL', `http://127.0.0.1:${port}`);
		try {
			await expect(
				fetchTranscript('abc', { playerUrl: 'http://player.youtube.test/youtubei/v1/player' })
			).rejects.toMatchObject({ kind: 'unavailable' });
			expect(seen).toEqual(['http://player.youtube.test/youtubei/v1/player']);

			for (const wrong of ['home-proxy:8888', 'ftp://proxy.test:21', 'not a url']) {
				vi.stubEnv('YOUTUBE_PROXY_URL', wrong);
				await expect(fetchTranscript('abc')).rejects.toMatchObject({
					kind: 'fetch',
					message: YOUTUBE_PROXY_URL_ERROR
				});
			}
		} finally {
			vi.unstubAllEnvs();
			proxy.close();
		}
	});

	it('asks YouTube through a SOCKS5 proxy in YOUTUBE_PROXY_URL', async () => {
		// A minimal SOCKS5 proxy (no auth) that answers the tunneled HTTP request itself.
		const targets: string[] = [];
		const proxy = createNetServer((socket) => {
			let stage = 0;
			socket.on('data', (data: Buffer) => {
				if (stage === 0) {
					stage = 1;
					socket.write(Buffer.from([5, 0]));
				} else if (stage === 1) {
					stage = 2;
					const type = data[3];
					const host =
						type === 3 ? data.subarray(5, 5 + data[4]!).toString() : data.subarray(4, 8).join('.');
					targets.push(`${host}:${data.readUInt16BE(data.length - 2)}`);
					socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
				} else {
					const body = JSON.stringify({
						playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'x' }
					});
					socket.end(
						`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`
					);
				}
			});
		});
		await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
		const { port } = proxy.address() as AddressInfo;
		const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
		try {
			for (const scheme of ['socks5', 'socks5h']) {
				targets.length = 0;
				vi.stubEnv('YOUTUBE_PROXY_URL', `${scheme}://127.0.0.1:${port}`);
				await expect(
					fetchTranscript('abc', { playerUrl: 'http://player.youtube.test/youtubei/v1/player' })
				).rejects.toMatchObject({ kind: 'unavailable' });
				expect(targets).toEqual(['player.youtube.test:80']);
			}
		} finally {
			warn.mockRestore();
			vi.unstubAllEnvs();
			proxy.close();
		}
	});

	it('says when YouTube blocks the server, and what helps', async () => {
		const blocked = (async () =>
			Response.json({
				playabilityStatus: {
					status: 'LOGIN_REQUIRED',
					reason: 'Sign in to confirm you’re not a bot'
				}
			})) as typeof globalThis.fetch;
		try {
			await expect(fetchTranscript('x', { fetch: blocked })).rejects.toMatchObject({
				kind: 'blocked',
				message: expect.stringContaining('Set YOUTUBE_PROXY_URL')
			});
			vi.stubEnv('YOUTUBE_PROXY_URL', 'http://user:pass@proxy.test:8080');
			const error = await fetchTranscript('x', { fetch: blocked }).catch((e: unknown) => e);
			expect(error).toMatchObject({ kind: 'blocked' });
			expect((error as Error).message).toContain('http://proxy.test:8080');
			expect((error as Error).message).not.toContain('pass');
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it('fetches captions only from YouTube', async () => {
		const youtube = fakeYoutube(
			[{ baseUrl: 'https://evil.test/t', languageCode: 'en' }],
			timedText
		);
		await expect(fetchTranscript('x', youtube)).rejects.toMatchObject({ kind: 'fetch' });
		expect(youtube.calls).toHaveLength(1);
	});

	it('prefers the uploader’s captions in the spoken language, then the automatic ones', () => {
		const de = { baseUrl: 'de', languageCode: 'de' };
		const en = { baseUrl: 'en', languageCode: 'en-GB' };
		const asrEn = { baseUrl: 'asr', languageCode: 'en', kind: 'asr' };
		expect(pickTrack([de, asrEn, en])).toBe(en);
		expect(pickTrack([de, asrEn])).toBe(asrEn);
		expect(pickTrack([de])).toBe(de);
		expect(pickTrack([])).toBeUndefined();
	});

	it('takes the spoken language of a dubbed video from its original audio track', () => {
		// As YouTube lists them: automatic tracks in every dub's language, Arabic first.
		const asrAr = { baseUrl: 'ar', languageCode: 'ar', kind: 'asr' };
		const asrEn = { baseUrl: 'asr-en', languageCode: 'en', kind: 'asr' };
		const asrDe = { baseUrl: 'asr-de', languageCode: 'de', kind: 'asr' };
		const tracklist = {
			audioTracks: [{ audioTrackId: 'pl.10' }, { audioTrackId: 'en-US.4' }],
			defaultAudioTrackIndex: 1
		};
		expect(spokenLanguage(tracklist)).toBe('en');
		expect(spokenLanguage({})).toBeUndefined();
		expect(pickTrack([asrAr, asrEn, asrDe], 'en')).toBe(asrEn);
		const own = { baseUrl: 'own', languageCode: 'en-US' };
		expect(pickTrack([asrAr, asrEn, own], 'en')).toBe(own);
		// Without the original audio, several automatic tracks say nothing: the uploader's first.
		const de = { baseUrl: 'de', languageCode: 'de' };
		expect(pickTrack([asrAr, asrEn, de])).toBe(de);
	});

	it('reads the track in the title’s language when YouTube doesn’t say what is spoken', () => {
		// A Korean video with fan subtitles in many languages, Arabic first, and no automatic track.
		const ar = { baseUrl: 'ar', languageCode: 'ar' };
		const en = { baseUrl: 'en', languageCode: 'en' };
		const ko = { baseUrl: 'ko', languageCode: 'ko' };
		expect(pickTrack([ar, en, ko])).toBe(ar);
		expect(pickTrack([ar, en, ko], undefined, 'ko')).toBe(ko);
		// The original audio track and a single automatic track say it better than the title.
		const asrJa = { baseUrl: 'asr-ja', languageCode: 'ja', kind: 'asr' };
		expect(pickTrack([ar, en, ko], 'en', 'ko')).toBe(en);
		expect(pickTrack([ar, asrJa], undefined, 'ko')).toBe(asrJa);
	});

	it('fetches the track the player API lists, without its format', async () => {
		const youtube = fakeYoutube(
			[{ baseUrl: 'https://youtube.test/timedtext?v=x&fmt=srv3', languageCode: 'en', kind: 'asr' }],
			timedText
		);
		const transcript = await fetchTranscript('jNQXAC9IVRw', youtube);
		expect(transcript).toMatchObject({ language: 'en', generated: true });
		expect(transcript.text).toContain('the elephants & more');
		expect(youtube.calls[1]).toBe('https://youtube.test/timedtext?v=x');
	});

	it('says why there is none', async () => {
		await expect(fetchTranscript('x', fakeYoutube([]))).rejects.toMatchObject({ kind: 'none' });
		await expect(
			fetchTranscript('x', fakeYoutube(undefined, '', 'LOGIN_REQUIRED'))
		).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringContaining('Sign in') });
		await expect(
			fetchTranscript('x', fakeYoutube([{ baseUrl: 'https://youtube.test/t', languageCode: 'en' }]))
		).rejects.toBeInstanceOf(TranscriptError);
	});
});

describe('robots.txt', () => {
	it('uses Hotaru’s group over *, and the longest match', () => {
		const rules = parseRobots(`# comment
User-agent: Googlebot
Disallow: /

User-agent: *
Disallow: /private/
Allow: /private/open

User-agent: Hotaru
User-agent: Other
Disallow: /drafts
Disallow:
`);
		expect(robotsAllow(rules, '/private/x')).toBe(true);
		expect(robotsAllow(rules, '/drafts/1')).toBe(false);

		const star = parseRobots(
			'User-agent: *\nDisallow: /private/\nAllow: /private/open\nDisallow: /*.pdf$'
		);
		expect(robotsAllow(star, '/private/x')).toBe(false);
		expect(robotsAllow(star, '/private/open/1')).toBe(true);
		expect(robotsAllow(star, '/files/a.pdf')).toBe(false);
		expect(robotsAllow(star, '/files/a.pdf?x')).toBe(true);
		expect(robotsAllow(parseRobots(''), '/anything')).toBe(true);
	});
});

describe('robots.txt verdicts', () => {
	it('allows a missing robots.txt, and nothing while the server fails to send it', async () => {
		const failing = await testServer({
			'/robots.txt': (_req, res) => res.writeHead(503).end()
		});
		const missing = await testServer({});
		try {
			expect(await robotsVerdict(failing.url('/a'), robotsOptions)).toBe('unreachable');
			expect(await robotsVerdict(missing.url('/a'), robotsOptions)).toBe('allowed');
			// One fetch for lookups of one site at the same time, and the answer is kept.
			await Promise.all([1, 2, 3].map(() => robotsVerdict(missing.url('/b'), robotsOptions)));
			expect(missing.hits['/robots.txt']).toBe(1);
		} finally {
			await failing.close();
			await missing.close();
		}
	});
});

describe('extracting an item’s text', () => {
	it('loads the article behind a teaser and counts its words', async () => {
		const id = item({ url: server.url('/article'), content: '<p>Only a teaser.</p>' });
		const result = await extractItemText(db, id, options);
		expect(result).toMatchObject({ source: 'article', failure: undefined });
		const stored = row(id);
		expect(stored.textSource).toBe('article');
		expect(stored.text).toContain('Paragraph 12 of the article.');
		expect(stored.content).toContain('Paragraph 12');
		expect(stored.contentExtractedAt).toEqual(NOW);
		expect(stored.wordCount).toBe(result!.wordCount);
		expect(stored.wordCount).toBeGreaterThan(300);
		expect(readingMinutes(stored.wordCount)).toBe(Math.round(stored.wordCount! / 230));
	});

	it('keeps the feed’s text when the feed is the article already, without a fetch', async () => {
		const before = server.hits['/article'] ?? 0;
		const long = `<p>${'word '.repeat(700)}</p>`;
		const id = item({ url: server.url('/article'), content: long });
		expect(await extractItemText(db, id, options)).toMatchObject({
			source: 'feed',
			wordCount: 700
		});
		expect(server.hits['/article'] ?? 0).toBe(before);
	});

	it('respects robots.txt, and stores why it kept the feed’s text', async () => {
		const id = item({ url: server.url('/private/article'), content: '<p>A teaser.</p>' });
		const result = await extractItemText(db, id, options);
		expect(result).toMatchObject({ source: 'feed', wordCount: 2 });
		expect(result?.failure).toContain('robots.txt');
		expect(server.hits['/private/article']).toBeUndefined();
		expect(row(id).extractionError).toContain('robots.txt');
	});

	it('keeps the feed’s text behind a paywall', async () => {
		const id = item({ url: server.url('/paywall'), content: '<p>A teaser.</p>' });
		const result = await extractItemText(db, id, options);
		expect(result).toMatchObject({ source: 'feed' });
		expect(result?.failure).toContain('paywall');
		expect(row(id).text).toBe('A teaser.');
	});

	it('uses a video’s transcript, or its description when it has none', async () => {
		const video = item(
			{ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', content: 'The description.' },
			'youtube',
			'https://www.youtube.com/feeds/videos.xml?channel_id=UC1'
		);
		const withCaptions = fakeYoutube(
			[{ baseUrl: 'https://youtube.test/t', languageCode: 'en' }],
			timedText
		);
		expect(
			await extractItemText(db, video, { ...options, transcript: withCaptions })
		).toMatchObject({ source: 'transcript', generated: false, wordCount: 9 });
		expect(row(video).text).toContain('elephants');
		expect(withCaptions.calls[0]).toBe('https://youtube.test/player');

		const without = await extractItemText(db, video, { ...options, transcript: fakeYoutube([]) });
		expect(without).toMatchObject({ source: 'description', failure: 'The video has no captions.' });
		expect(row(video).text).toBe('The description.');
	});

	it('keeps an article the reader loaded while the stage waited for the page', async () => {
		const id = item({ url: server.url('/paywall'), content: '<p>A teaser.</p>' });
		// The stage's request is held until the reader has loaded the article.
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const stage = extractItemText(db, id, {
			...options,
			pool: {
				run: async (_url: string, request: () => Promise<unknown>) => (await held, request())
			} as never
		});
		db.update(items)
			.set({ url: server.url('/article') })
			.where(eq(items.id, id))
			.run();
		expect(await loadFullArticle(db, alice, id, options)).toEqual({ ok: true });
		expect(row(id)).toMatchObject({ textSource: 'article' });
		release();
		expect(await stage).toMatchObject({ source: 'article', failure: undefined });
		expect(row(id)).toMatchObject({ textSource: 'article', extractionError: null });
		expect(row(id).text).toContain('Paragraph 12');
	});

	it('lists the user’s sources whose extraction failed', async () => {
		const ok = item(
			{ url: server.url('/article'), content: '<p>Teaser.</p>' },
			'rss',
			'https://a.test/feed'
		);
		const paywalled = item(
			{ url: server.url('/paywall'), content: '<p>Teaser.</p>' },
			'rss',
			'https://b.test/feed'
		);
		await extractItemText(db, ok, options);
		await extractItemText(db, paywalled, options);
		expect(extractionFailures(db, alice, NOW)).toMatchObject([
			{ items: 1, failed: 1, lastError: expect.stringContaining('paywall') }
		]);
		expect(extractionFailures(db, createUser(db, 'bob'), NOW)).toEqual([]);
	});

	it('is pruned with the content, keeping the word count', async () => {
		const id = item({ url: server.url('/article'), content: '<p>Teaser.</p>' });
		await extractItemText(db, id, options);
		pruneItemContent(db, { now: new Date(NOW.getTime() + 100 * 86_400_000) });
		expect(row(id)).toMatchObject({ text: null, content: null });
		expect(row(id).wordCount).toBeGreaterThan(300);
	});

	it('runs as the pipeline’s first stage', async () => {
		ensurePipelineEnabledSince(db, new Date(0));
		item({ url: server.url('/article'), content: '<p>Teaser.</p>' });
		pipeline = await Pipeline.open(db, {
			stages: [extractStage({ dispatcher: unrestrictedDispatcher() })],
			now: () => NOW,
			log: () => {}
		});
		await pipeline.idle();
		const [step] = db.select().from(itemPipelineSteps).all();
		expect(step).toMatchObject({ stage: 'extract', status: 'done' });
		expect(step?.note).toMatch(/^Article · [\d,]+ words$/);
	});
});
