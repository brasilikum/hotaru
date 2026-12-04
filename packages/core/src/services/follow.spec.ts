import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { sources, subscriptions, tags, userItems } from '../db/schema.ts';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { HostPool } from '../feeds/pool.ts';
import { rss, testServer } from '../feeds/test-server.ts';
import { discoverForUser, followFeed } from './follow.ts';
import { addItems } from './items.ts';
import {
	editSubscription,
	getSubscription,
	listSubscriptions,
	listTags,
	normalizeTags,
	subscribe,
	unsubscribe
} from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let server: Awaited<ReturnType<typeof testServer>>;
const options = {
	dispatcher: unrestrictedDispatcher(),
	pool: new HostPool({ hostSpacingMs: 0 }),
	timeoutMs: 2_000
};

beforeAll(async () => {
	server = await testServer({
		'/feed.xml': (_req, res) =>
			res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(
				rss([
					{ guid: '1', title: 'One', link: 'https://site.test/1' },
					{ guid: '2', title: 'Two', link: 'https://site.test/2' }
				])
			),
		'/page': (_req, res) =>
			res
				.writeHead(200, { 'content-type': 'text/html' })
				.end(
					'<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head></html>'
				)
	});
});
afterAll(() => server.close());

let db: Db;
let alice: string;
let bob: string;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

const countItems = (userId: string) =>
	db.select().from(userItems).where(eq(userItems.userId, userId)).all().length;

describe('followFeed', () => {
	it('follows a new feed, fetches it once and gives the user its items', async () => {
		const result = await followFeed(
			db,
			alice,
			{ url: server.url('/feed.xml'), title: '  My feed ', tags: ['News', ' news ', 'News'] },
			options
		);
		expect(result.created).toBe(true);
		expect(result.refresh).toMatchObject({ outcome: 'updated', newItems: 2 });
		expect(result.subscription).toMatchObject({
			title: 'My feed',
			url: server.url('/feed.xml'),
			tags: ['News'],
			paused: false
		});
		expect(result.subscription.lastFetchedAt).not.toBeNull();
		expect(countItems(alice)).toBe(2);
	});

	it('changes nothing when the user already follows the feed', async () => {
		const first = await followFeed(db, alice, { url: server.url('/feed.xml') }, options);
		const again = await followFeed(
			db,
			alice,
			{ url: server.url('/feed.xml'), title: 'Other', tags: ['x'] },
			options
		);
		expect(again).toEqual({ subscription: first.subscription, created: false });
	});

	it('shares a source others follow without fetching it again', async () => {
		await followFeed(db, alice, { url: server.url('/feed.xml') }, options);
		const hits = server.hits['/feed.xml'];
		const result = await followFeed(db, bob, { url: server.url('/feed.xml') }, options);
		expect(result.created).toBe(true);
		expect(result.refresh).toBeUndefined();
		expect(server.hits['/feed.xml']).toBe(hits);
		expect(countItems(bob)).toBe(2);
	});

	it('keeps nothing when the first fetch fails', async () => {
		await expect(
			followFeed(db, alice, { url: server.url('/missing'), tags: ['Gone'] }, options)
		).rejects.toMatchObject({ name: 'FeedFetchError', kind: 'http', httpStatus: 404 });
		await expect(
			followFeed(db, alice, { url: server.url('/page') }, options)
		).rejects.toMatchObject({ kind: 'not_feed' });
		expect(db.select().from(sources).all()).toEqual([]);
		expect(db.select().from(subscriptions).all()).toEqual([]);
		expect(listTags(db, alice)).toEqual([]);
	});

	it('keeps a source someone else follows when the user’s first fetch fails', async () => {
		subscribe(db, bob, { type: 'rss', url: server.url('/missing') });
		await expect(
			followFeed(db, alice, { url: server.url('/missing') }, options)
		).rejects.toMatchObject({ kind: 'http' });
		expect(db.select().from(sources).all()).toHaveLength(1);
		expect(listSubscriptions(db, alice)).toEqual([]);
		expect(listSubscriptions(db, bob)).toHaveLength(1);
	});

	it('checks a shared source whose fetches fail instead of trusting it', async () => {
		const { source } = subscribe(db, bob, { type: 'rss', url: server.url('/missing') });
		db.update(sources)
			.set({ lastFetchedAt: new Date(), consecutiveFailures: 3 })
			.where(eq(sources.id, source.id))
			.run();
		await expect(
			followFeed(db, alice, { url: server.url('/missing') }, options)
		).rejects.toMatchObject({ kind: 'http' });
		expect(listSubscriptions(db, alice)).toEqual([]);
	});

	it('removes a leftover source nobody follows, unless it has items', async () => {
		// Followed and left again before: the source row stays for retention.
		const empty = subscribe(db, bob, { type: 'rss', url: server.url('/missing') });
		unsubscribe(db, bob, empty.subscription.id);
		await expect(
			followFeed(db, alice, { url: server.url('/missing') }, options)
		).rejects.toMatchObject({ kind: 'http' });
		expect(db.select().from(sources).all()).toEqual([]);

		// One with items (a former subscriber may have starred some) stays.
		const kept = subscribe(db, bob, { type: 'rss', url: server.url('/gone') });
		addItems(db, kept.source.id, [
			{ guid: 'g', title: 'Kept', publishedAt: new Date('2026-11-01T00:00:00Z') }
		]);
		unsubscribe(db, bob, kept.subscription.id);
		await expect(
			followFeed(db, alice, { url: server.url('/gone') }, options)
		).rejects.toMatchObject({ kind: 'http' });
		expect(db.select().from(sources).all()).toHaveLength(1);
	});

	it('rejects addresses that aren’t http(s)', async () => {
		await expect(followFeed(db, alice, { url: 'file:///etc/passwd' })).rejects.toMatchObject({
			name: 'DiscoveryError'
		});
	});
});

describe('discoverForUser', () => {
	it('marks the feeds the user already follows', async () => {
		const before = await discoverForUser(db, alice, server.url('/page'), options);
		expect(before).toMatchObject([{ url: server.url('/feed.xml'), subscriptionId: null }]);

		const { subscription } = await followFeed(db, alice, { url: server.url('/feed.xml') }, options);
		const after = await discoverForUser(db, alice, server.url('/page'), options);
		expect(after[0]!.subscriptionId).toBe(subscription.id);
		const forBob = await discoverForUser(db, bob, server.url('/page'), options);
		expect(forBob[0]!.subscriptionId).toBeNull();
	});
});

describe('editSubscription', () => {
	it('renames, resets the name, pauses and replaces tags', () => {
		const { subscription } = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/feed',
			tags: ['Old', 'Keep']
		});
		subscribe(db, alice, { type: 'rss', url: 'https://example.test/other', tags: ['Keep'] });

		const renamed = editSubscription(db, alice, subscription.id, {
			title: '  New   name ',
			paused: true,
			tags: ['Keep', 'Fresh']
		});
		expect(renamed).toMatchObject({ title: 'New name', paused: true, tags: ['Fresh', 'Keep'] });
		// "Old" is used nowhere now; "Keep" still is.
		expect(listTags(db, alice)).toEqual(['Fresh', 'Keep']);
		// Another spelling of an existing tag is that tag.
		expect(editSubscription(db, alice, subscription.id, { tags: ['keep', 'FRESH'] })!.tags).toEqual(
			['Fresh', 'Keep']
		);

		const reset = editSubscription(db, alice, subscription.id, { title: '', tags: [] });
		expect(reset).toMatchObject({ title: 'https://example.test/feed', paused: true, tags: [] });
		expect(listTags(db, alice)).toEqual(['Keep']);

		// Fields that aren't sent stay as they are.
		expect(editSubscription(db, alice, subscription.id, {})).toEqual(reset);
	});

	it('only lets users edit their own subscriptions', () => {
		const { subscription } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/f' });
		expect(editSubscription(db, bob, subscription.id, { title: 'Mine', tags: ['x'] })).toBe(
			undefined
		);
		expect(getSubscription(db, bob, subscription.id)).toBeUndefined();
		expect(getSubscription(db, alice, subscription.id)).toMatchObject({ tags: [] });
		expect(listTags(db, bob)).toEqual([]);
	});

	it('removes tags nobody uses when the user unsubscribes', () => {
		const { subscription } = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/f',
			tags: ['Solo']
		});
		unsubscribe(db, alice, subscription.id);
		expect(db.select().from(tags).all()).toEqual([]);
	});
});

describe('normalizeTags', () => {
	it('trims, collapses, dedupes and caps tag names', () => {
		expect(normalizeTags([' a  b ', 'A B', '', '   ', 'c'])).toEqual(['a b', 'c']);
		expect(normalizeTags(['x'.repeat(100)])[0]).toHaveLength(60);
		expect(normalizeTags(Array.from({ length: 30 }, (_, i) => `t${i}`))).toHaveLength(20);
	});
});
