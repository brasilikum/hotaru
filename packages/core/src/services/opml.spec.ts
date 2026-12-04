import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { sources } from '../db/schema.ts';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { HostPool } from '../feeds/pool.ts';
import { rss, testServer } from '../feeds/test-server.ts';
import { getImportJob, latestImportJob, startImport, type ImportJob } from './import-jobs.ts';
import { exportOpml, importSubscriptions, OpmlError, readOpml } from './opml.ts';
import { sourceTypeOf } from './sources.ts';
import { listSubscriptions, subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

const inoreader = readFileSync(new URL('./fixtures/inoreader.opml', import.meta.url), 'utf8');
const youtube = 'https://www.youtube.com/feeds/videos.xml?channel_id=UCexample0000000000000000';

let db: Db;
let alice: string;
let bob: string;
beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

/** What a round trip must keep: feed, type, title and tags. */
const subscriptionSet = (userId: string) =>
	listSubscriptions(db, userId)
		.map((s) => ({ type: s.type, url: s.url, title: s.title, tags: [...s.tags].sort() }))
		.sort((a, b) => a.url.localeCompare(b.url));

describe('readOpml', () => {
	it('merges repeated feeds, turns folders into tags and reports invalid entries', () => {
		const { entries, invalid, repeated } = readOpml(inoreader);
		expect(repeated).toBe(2);
		expect(entries).toEqual([
			{
				type: 'youtube',
				url: youtube,
				title: 'Example Channel (YouTube)',
				siteUrl: 'https://www.youtube.com/channel/UCexample0000000000000000',
				tags: ['⭐️ Favorites', 'Video 📺']
			},
			{
				type: 'rss',
				url: 'https://blog.example.com/feed/',
				title: 'Design & Code',
				siteUrl: 'https://blog.example.com/',
				tags: ['⭐️ Favorites', 'Art & Design 🎨']
			},
			{
				type: 'rss',
				url: 'https://notes.example.org/feed.json?a=1&b=2',
				title: 'Loose feed',
				siteUrl: undefined,
				tags: []
			}
		]);
		expect(invalid).toEqual([
			{ title: 'Broken entry', url: 'javascript:alert(1)', reason: 'Not an http(s) URL' },
			{ title: 'No URL', reason: 'No feed URL' }
		]);
	});

	it('rejects files that are not OPML and accepts an empty one', () => {
		expect(() => readOpml('<rss version="2.0"><channel/></rss>')).toThrow(OpmlError);
		expect(() => readOpml('not xml at all')).toThrow(OpmlError);
		expect(readOpml('<opml version="2.0"><head/><body/></opml>').entries).toEqual([]);
	});

	it('recognizes YouTube feeds', () => {
		expect(sourceTypeOf(youtube)).toBe('youtube');
		expect(sourceTypeOf('https://youtube.com/feeds/videos.xml?playlist_id=PL1')).toBe('youtube');
		expect(sourceTypeOf('https://www.youtube.com/channel/UC1')).toBe('rss');
		expect(sourceTypeOf('https://example.com/feeds/videos.xml')).toBe('rss');
	});
});

describe('importSubscriptions', () => {
	it('subscribes and keeps titles and tags on the user’s subscriptions only', () => {
		const result = importSubscriptions(db, alice, readOpml(inoreader).entries);
		expect(result.added).toHaveLength(3);
		expect(result.skipped).toHaveLength(0);
		expect(subscriptionSet(alice)).toEqual([
			{
				type: 'rss',
				url: 'https://blog.example.com/feed/',
				title: 'Design & Code',
				tags: ['Art & Design 🎨', '⭐️ Favorites']
			},
			{
				type: 'rss',
				url: 'https://notes.example.org/feed.json?a=1&b=2',
				title: 'Loose feed',
				tags: []
			},
			{
				type: 'youtube',
				url: youtube,
				title: 'Example Channel (YouTube)',
				tags: ['Video 📺', '⭐️ Favorites']
			}
		]);
		const source = db
			.select()
			.from(sources)
			.where(eq(sources.url, 'https://blog.example.com/feed/'))
			.get();
		// Shared sources take nothing from one user's file; the fetcher names them from the feed.
		expect(source).toMatchObject({ title: null, siteUrl: null });
	});

	it('skips feeds the user follows, but adds their missing tags', () => {
		subscribe(db, alice, { type: 'rss', url: 'https://blog.example.com/feed/', tags: ['Mine'] });
		const result = importSubscriptions(db, alice, readOpml(inoreader).entries);
		expect(result.added).toHaveLength(2);
		expect(result.skipped).toEqual([
			{ title: 'Design & Code', url: 'https://blog.example.com/feed/' }
		]);
		const design = listSubscriptions(db, alice).find(
			(s) => s.url === 'https://blog.example.com/feed/'
		);
		expect(design?.tags.sort()).toEqual(['Art & Design 🎨', 'Mine', '⭐️ Favorites']);

		const again = importSubscriptions(db, alice, readOpml(inoreader).entries);
		expect(again).toMatchObject({ added: [], skipped: { length: 3 } });
	});

	it('recognizes a feed that moved since the file was exported', () => {
		const { source } = subscribe(db, alice, {
			type: 'rss',
			url: 'https://blog.example.com/feed.xml'
		});
		db.update(sources)
			.set({ config: { previousUrls: ['https://blog.example.com/feed/'] } })
			.where(eq(sources.id, source.id))
			.run();
		const result = importSubscriptions(db, alice, readOpml(inoreader).entries);
		expect(result.skipped).toEqual([
			{ title: 'Design & Code', url: 'https://blog.example.com/feed/' }
		]);
		expect(listSubscriptions(db, alice)).toHaveLength(3);
	});

	it('shares sources with other users and can leave out the folders', () => {
		importSubscriptions(db, alice, readOpml(inoreader).entries);
		importSubscriptions(db, bob, readOpml(inoreader).entries, { keepTags: false });
		expect(db.select().from(sources).all()).toHaveLength(3);
		expect(listSubscriptions(db, bob).every((s) => s.tags.length === 0)).toBe(true);
	});

	it('reports progress', () => {
		const calls: string[] = [];
		importSubscriptions(db, alice, readOpml(inoreader).entries, {
			onProgress: (done, total) => calls.push(`${done}/${total}`)
		});
		expect(calls).toEqual(['1/3', '2/3', '3/3']);
	});
});

describe('exportOpml', () => {
	it('round-trips: export, then import for another user, gives the same subscriptions', () => {
		importSubscriptions(db, alice, readOpml(inoreader).entries);
		subscribe(db, alice, { type: 'rss', url: 'https://plain.example.net/rss' });
		const opml = exportOpml(db, alice, new Date('2026-11-12T12:00:00Z'));
		expect(opml).toContain('<title>Hotaru subscriptions</title>');
		expect(opml).toContain('xmlUrl="https://notes.example.org/feed.json?a=1&amp;b=2"');

		importSubscriptions(db, bob, readOpml(opml).entries);
		expect(subscriptionSet(bob)).toEqual(subscriptionSet(alice));
	});

	it('exports nothing for a user without subscriptions, and that file imports cleanly', () => {
		const opml = exportOpml(db, bob);
		expect(readOpml(opml)).toEqual({ entries: [], invalid: [], repeated: 0 });
	});

	it('only exports the user’s own subscriptions', () => {
		subscribe(db, alice, { type: 'rss', url: 'https://alice.example/feed' });
		expect(exportOpml(db, bob)).not.toContain('alice.example');
	});
});

describe('startImport', () => {
	let server: Awaited<ReturnType<typeof testServer>>;
	beforeAll(async () => {
		server = await testServer({
			'/ok': (_req, res) =>
				res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(
					rss([
						{ guid: '1', title: 'One' },
						{ guid: '2', title: 'Two' }
					])
				)
		});
	});
	afterAll(() => server.close());

	const opmlFor = (...urls: string[]) =>
		`<opml version="2.0"><body>${urls.map((u, i) => `<outline text="Feed ${i}" type="rss" xmlUrl="${u}"/>`).join('')}</body></opml>`;
	const refresh = {
		dispatcher: unrestrictedDispatcher(),
		pool: new HostPool({ hostSpacingMs: 0 })
	};
	const settled = async (job: ImportJob) => {
		for (let i = 0; i < 100 && job.status !== 'done'; i++)
			await new Promise((r) => setTimeout(r, 20));
		return job;
	};

	it('saves the subscriptions at once and fetches the new sources in the background', async () => {
		const job = startImport(db, alice, opmlFor(server.url('/ok'), server.url('/missing')), {
			fileName: 'feeds.opml',
			refresh
		});
		expect(job).toMatchObject({ status: 'fetching', feeds: 2, added: 2, skipped: 0 });
		expect(listSubscriptions(db, alice)).toHaveLength(2);
		expect(getImportJob(alice, job.id)).toBe(job);
		expect(getImportJob(bob, job.id)).toBeUndefined();
		expect(latestImportJob(alice)).toBe(job);

		await settled(job);
		expect(job.status).toBe('done');
		expect(job.fetch).toMatchObject({ total: 2, done: 2, ok: 1, newItems: 2 });
		expect(job.fetch.failed).toEqual([
			{ title: 'Feed 1', url: server.url('/missing'), error: 'HTTP 404 Not Found' }
		]);
	});

	it('does not fetch sources that are already fetched, or when told not to', async () => {
		await settled(startImport(db, alice, opmlFor(server.url('/ok')), { refresh }));
		const shared = startImport(db, bob, opmlFor(server.url('/ok')), { refresh });
		expect(shared).toMatchObject({ status: 'done', added: 1, fetch: { total: 0 } });

		const skipped = startImport(db, alice, opmlFor('https://later.example/feed'), { fetch: false });
		expect(skipped).toMatchObject({ status: 'done', added: 1, fetch: { total: 0 } });
	});

	it('throws for a file that is not OPML and saves nothing', () => {
		expect(() => startImport(db, alice, '<html></html>')).toThrow(OpmlError);
		expect(listSubscriptions(db, alice)).toEqual([]);
	});
});
