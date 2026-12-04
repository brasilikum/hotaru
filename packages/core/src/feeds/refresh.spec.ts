import { eq } from 'drizzle-orm';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, sources, userItems } from '../db/schema.ts';
import { subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { unrestrictedDispatcher } from './http.ts';
import { HostPool } from './pool.ts';
import { refreshSource, refreshSources, type RefreshOptions } from './refresh.ts';
import { rss, testServer } from './test-server.ts';

type Feed = Parameters<typeof rss>[0];
let feeds: Record<string, { body: string; etag?: string; status?: number }> = {};
let server: Awaited<ReturnType<typeof testServer>>;

function serve(path: string) {
	return (req: { headers: Record<string, unknown> }, res: ServerResponse) => {
		const feed = feeds[path];
		if (!feed) return res.writeHead(404).end();
		if (feed.status) return res.writeHead(feed.status).end();
		if (feed.etag && req.headers['if-none-match'] === feed.etag) return res.writeHead(304).end();
		res.writeHead(200, {
			'content-type': 'application/rss+xml',
			...(feed.etag ? { etag: feed.etag } : {})
		});
		res.end(feed.body);
	};
}

beforeAll(async () => {
	server = await testServer({
		'/a': serve('/a'),
		'/b': serve('/b'),
		'/old': (_req, res) => res.writeHead(301, { location: '/a' }).end()
	});
});
afterAll(() => server.close());

let db: Db;
let alice: string;
let bob: string;
const options: RefreshOptions = {
	dispatcher: unrestrictedDispatcher(),
	pool: new HostPool({ hostSpacingMs: 0 }),
	now: () => new Date('2026-11-12T12:00:00Z'),
	// Page images have their own tests (page-image.spec.ts); these items link to nowhere.
	pageImages: false
};
const setFeed = (path: string, entries: Feed, extra: { etag?: string; status?: number } = {}) => {
	feeds[path] = { body: rss(entries), ...extra };
};
const source = (id: string) => db.select().from(sources).where(eq(sources.id, id)).get()!;

beforeEach(() => {
	feeds = {};
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

describe('refreshSource', () => {
	it('stores new items for every subscriber and the feed title, once', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		subscribe(db, bob, { type: 'rss', url: server.url('/a') });
		setFeed('/a', [
			{ guid: '1', title: 'One', link: 'https://site.test/1' },
			{ guid: '2', title: 'Two', link: 'https://site.test/2?utm_source=rss' }
		]);

		const first = await refreshSource(db, s.id, options);
		expect(first).toMatchObject({ outcome: 'updated', newItems: 2, feedItems: 2 });
		expect(db.select().from(userItems).all()).toHaveLength(4);
		expect(source(s.id)).toMatchObject({
			title: 'Test feed',
			siteUrl: 'https://site.test/',
			status: 'ok',
			consecutiveFailures: 0,
			lastFetchedAt: new Date('2026-11-12T12:00:00Z'),
			lastItemAt: new Date('2026-11-10T10:00:00Z')
		});
		expect(
			db
				.select({ url: items.url })
				.from(items)
				.all()
				.map((i) => i.url)
		).toContain('https://site.test/2');

		const again = await refreshSource(db, s.id, options);
		expect(again).toMatchObject({ outcome: 'updated', newItems: 0 });
		expect(db.select().from(items).all()).toHaveLength(2);
	});

	it('uses the ETag and skips parsing when the feed is unchanged', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		setFeed('/a', [{ guid: '1', title: 'One' }], { etag: '"e1"' });
		await refreshSource(db, s.id, options);
		expect(source(s.id).etag).toBe('"e1"');
		expect(await refreshSource(db, s.id, options)).toMatchObject({ outcome: 'not_modified' });
	});

	it('does not repeat a post when the feed changes its guid but not its URL', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		setFeed('/a', [{ guid: 'old-1', title: 'One', link: 'https://site.test/1' }]);
		await refreshSource(db, s.id, options);
		setFeed('/a', [
			{ guid: 'new-1', title: 'One', link: 'https://site.test/1' },
			{ guid: 'new-2', title: 'Two', link: 'https://site.test/2' }
		]);
		expect(await refreshSource(db, s.id, options)).toMatchObject({ newItems: 1 });
	});

	it('keeps entries that share one URL, like a changelog', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		const link = 'https://site.test/changelog';
		setFeed('/a', [{ guid: 'v1', title: 'v1', link }]);
		await refreshSource(db, s.id, options);
		setFeed('/a', [
			{ guid: 'v2', title: 'v2', link },
			{ guid: 'v1', title: 'v1', link }
		]);
		expect(await refreshSource(db, s.id, options)).toMatchObject({ newItems: 1 });
		expect(db.select().from(items).all()).toHaveLength(2);
	});

	it('records failures, counts them, and recovers', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		const failed = await refreshSource(db, s.id, options);
		expect(failed).toMatchObject({ outcome: 'failed', error: { kind: 'http', httpStatus: 404 } });
		await refreshSource(db, s.id, options);
		expect(source(s.id)).toMatchObject({
			status: 'failing',
			consecutiveFailures: 2,
			lastError: 'HTTP 404 Not Found'
		});

		setFeed('/a', [{ guid: '1', title: 'One' }]);
		await refreshSource(db, s.id, options);
		expect(source(s.id)).toMatchObject({ status: 'ok', consecutiveFailures: 0, lastError: null });
	});

	it('marks a source dead on 410 Gone', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		setFeed('/a', [], { status: 410 });
		await refreshSource(db, s.id, options);
		expect(source(s.id).status).toBe('dead');
	});

	it('records a feed that is not a feed', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		feeds['/a'] = { body: '<!doctype html><html><body>Hello</body></html>' };
		expect(await refreshSource(db, s.id, options)).toMatchObject({ error: { kind: 'not_feed' } });
	});

	it('follows a permanent move and still finds the source by its old URL', async () => {
		setFeed('/a', [{ guid: '1', title: 'One' }]);
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/old') });
		expect(await refreshSource(db, s.id, options)).toMatchObject({ movedTo: server.url('/a') });
		expect(source(s.id)).toMatchObject({
			url: server.url('/a'),
			config: { previousUrls: [server.url('/old')] }
		});

		// Following the old URL (an old bookmark, an OPML export) gives the moved source.
		const { source: again } = subscribe(db, bob, { type: 'rss', url: server.url('/old') });
		expect(again.id).toBe(s.id);
		expect(db.select().from(sources).all()).toHaveLength(1);
	});

	it('keeps the old URL when another source already has the new one', async () => {
		setFeed('/a', [{ guid: '1', title: 'One' }]);
		subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		const { source: old } = subscribe(db, bob, { type: 'rss', url: server.url('/old') });
		const result = await refreshSource(db, old.id, options);
		expect(result.movedTo).toBeUndefined();
		expect(source(old.id).url).toBe(server.url('/old'));
	});

	it('takes at most maxItems, newest first', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/a') });
		setFeed(
			'/a',
			Array.from({ length: 5 }, (_, i) => ({
				guid: `${i}`,
				title: `Item ${i}`,
				date: `Tue, 0${i + 1} Nov 2026 10:00:00 GMT`
			}))
		);
		expect(await refreshSource(db, s.id, { ...options, maxItems: 2 })).toMatchObject({
			newItems: 2,
			feedItems: 5
		});
		expect(
			db
				.select({ guid: items.guid })
				.from(items)
				.all()
				.map((i) => i.guid)
				.sort()
		).toEqual(['3', '4']);
	});
});

describe('refreshSources', () => {
	it('refreshes several sources and reports each', async () => {
		setFeed('/a', [{ guid: '1', title: 'One' }]);
		const a = subscribe(db, alice, { type: 'rss', url: server.url('/a') }).source;
		const b = subscribe(db, alice, { type: 'rss', url: server.url('/b') }).source;
		const seen: string[] = [];
		const results = await refreshSources(db, [a.id, b.id], {
			...options,
			onResult: (r) => seen.push(r.sourceId)
		});
		expect(results.map((r) => r.outcome)).toEqual(['updated', 'failed']);
		expect(seen.sort()).toEqual([a.id, b.id].sort());
	});
});
