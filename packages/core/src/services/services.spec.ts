import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, sources } from '../db/schema.ts';
import { streamEvents, type ItemsArrived } from '../events.ts';
import {
	addItems,
	arrivedSince,
	decodeCursor,
	encodeCursor,
	getItem,
	itemTranscript,
	markAllRead,
	markItemsRead,
	stream,
	streamTagIds,
	streamTagIdsQuery,
	streamQuery,
	unreadCount,
	updateItemState,
	votes,
	type NewItem
} from './items.ts';
import { readingPreferences, updateReadingPreferences } from './preferences.ts';
import { pruneItemContent } from './retention.ts';
import {
	editSubscription,
	getSubscription,
	listSubscriptions,
	MAX_WEIGHT,
	MIN_WEIGHT,
	NEUTRAL_WEIGHT,
	subscribe,
	unsubscribe,
	updateSubscription
} from './sources.ts';
import { listTagCounts } from './tags.ts';
import { createUser, testDb } from './test-db.ts';

const day = 86_400_000;
const at = (iso: string) => new Date(iso);
const item = (n: number, publishedAt = new Date(Date.UTC(2026, 10, n))): NewItem => ({
	guid: `item-${n}`,
	url: `https://example.test/${n}`,
	title: `Item ${n}`,
	content: `<p>Content ${n}</p>`,
	publishedAt
});

let db: Db;
let sqlite: ReturnType<typeof testDb>['sqlite'];
let alice: string;
let bob: string;

beforeEach(() => {
	({ db, sqlite } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

describe('subscriptions', () => {
	it('shares one source between users who follow the same URL', () => {
		const a = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		const b = subscribe(db, bob, { type: 'rss', url: 'https://example.test/feed', title: 'Mine' });
		expect(b.source.id).toBe(a.source.id);
		expect(db.select().from(sources).all()).toHaveLength(1);
		expect(listSubscriptions(db, bob)[0]?.title).toBe('Mine');
		expect(listSubscriptions(db, alice)[0]?.title).toBe('https://example.test/feed');
	});

	it('is idempotent and keeps tags per user', () => {
		subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed', tags: ['Tech', 'Tech'] });
		subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed', tags: ['Favorites'] });
		subscribe(db, bob, { type: 'rss', url: 'https://example.test/feed', tags: ['News'] });
		expect(listSubscriptions(db, alice)).toMatchObject([{ tags: ['Favorites', 'Tech'] }]);
		expect(listSubscriptions(db, bob)).toMatchObject([{ tags: ['News'] }]);
	});

	it('only lets users change or remove their own subscriptions', () => {
		const { subscription } = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/feed'
		});
		expect(updateSubscription(db, bob, subscription.id, { paused: true })).toBe(false);
		expect(unsubscribe(db, bob, subscription.id)).toBe(false);
		expect(listSubscriptions(db, alice)).toMatchObject([{ paused: false }]);
		expect(updateSubscription(db, alice, subscription.id, { paused: true })).toBe(true);
		expect(listSubscriptions(db, alice)).toMatchObject([{ paused: true }]);
	});

	it('keeps a weight per user, neutral by default, and shows it on their items (SI-538)', () => {
		const a = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		const b = subscribe(db, bob, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, a.source.id, [item(1)]);
		expect(listSubscriptions(db, alice)).toMatchObject([{ weight: NEUTRAL_WEIGHT }]);

		expect(editSubscription(db, alice, a.subscription.id, { weight: 1.504 })).toMatchObject({
			weight: 1.5
		});
		expect(stream(db, alice)[0]?.sourceWeight).toBe(1.5);
		expect(stream(db, bob)[0]?.sourceWeight).toBe(1);
		expect(listSubscriptions(db, bob)).toMatchObject([{ weight: 1 }]);

		// Out of range: refused, the weight stays.
		for (const weight of [0, MIN_WEIGHT - 0.01, MAX_WEIGHT + 0.5, Number.NaN])
			expect(() => editSubscription(db, alice, a.subscription.id, { weight })).toThrow(RangeError);
		expect(getSubscription(db, alice, a.subscription.id)?.weight).toBe(1.5);
		expect(editSubscription(db, bob, a.subscription.id, { weight: 2 })).toBeUndefined();
		expect(getSubscription(db, bob, b.subscription.id)?.weight).toBe(1);
	});

	it('keeps the weight of an item whose source the user left, for the reader', () => {
		const { source, subscription } = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/feed'
		});
		addItems(db, source.id, [item(1)]);
		const [entry] = stream(db, alice);
		updateItemState(db, alice, entry!.itemId, { starred: true });
		unsubscribe(db, alice, subscription.id);
		expect(getItem(db, alice, entry!.itemId)?.sourceWeight).toBe(1);
	});
});

describe('stream', () => {
	it('shows each user only items of sources they follow', () => {
		const shared = subscribe(db, alice, { type: 'rss', url: 'https://example.test/shared' });
		subscribe(db, bob, { type: 'rss', url: 'https://example.test/shared' });
		const own = subscribe(db, alice, { type: 'rss', url: 'https://example.test/alice' });
		addItems(db, shared.source.id, [item(1)]);
		addItems(db, own.source.id, [item(2)]);

		expect(stream(db, alice).map((e) => e.title)).toEqual(['Item 2', 'Item 1']);
		expect(stream(db, bob).map((e) => e.title)).toEqual(['Item 1']);
	});

	it('skips items it already has and hands new ones to every subscriber', () => {
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		subscribe(db, bob, { type: 'rss', url: 'https://example.test/feed' });
		expect(addItems(db, source.id, [item(1), item(2)])).toBe(2);
		expect(addItems(db, source.id, [item(2), item(3)])).toBe(1);
		expect(stream(db, bob)).toHaveLength(3);
		expect(db.select().from(sources).get()?.lastItemAt).toEqual(item(3).publishedAt);
	});

	it('gives a new subscriber the latest items of a source others follow', () => {
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, source.id, [item(1), item(2)]);
		subscribe(db, bob, { type: 'rss', url: 'https://example.test/feed' });
		expect(stream(db, bob)).toHaveLength(2);
	});

	it('hides paused sources and pages with a cursor', () => {
		const { source, subscription } = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/feed'
		});
		addItems(
			db,
			source.id,
			[1, 2, 3, 4, 5].map((n) => item(n))
		);

		const first = stream(db, alice, { limit: 2 });
		expect(first.map((e) => e.title)).toEqual(['Item 5', 'Item 4']);
		const last = first.at(-1)!;
		const next = stream(db, alice, {
			limit: 2,
			after: { publishedAt: last.publishedAt, itemId: last.itemId }
		});
		expect(next.map((e) => e.title)).toEqual(['Item 3', 'Item 2']);

		updateSubscription(db, alice, subscription.id, { paused: true });
		expect(stream(db, alice)).toEqual([]);
	});

	it('pages correctly through items with the same publish date', () => {
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		const same = at('2026-11-12T08:00:00Z');
		addItems(
			db,
			source.id,
			[1, 2, 3].map((n) => item(n, same))
		);
		const seen: string[] = [];
		let after;
		for (let page = 0; page < 3; page++) {
			const entries = stream(db, alice, { limit: 1, after });
			seen.push(...entries.map((e) => e.title));
			const last = entries.at(-1)!;
			after = { publishedAt: last.publishedAt, itemId: last.itemId };
		}
		expect(seen.sort()).toEqual(['Item 1', 'Item 2', 'Item 3']);
	});

	it.each([
		['first page', {}],
		[
			'next page, unread only',
			{ after: { publishedAt: new Date(), itemId: 'x' }, unreadOnly: true }
		],
		['unread, filtered by tag', { unreadOnly: true, tagId: 'x' }],
		['unread, filtered by keyword', { unreadOnly: true, keywordId: 'x' }],
		['unread, filtered by topic', { unreadOnly: true, topicId: 'x' }]
	])('uses the stream index without sorting (%s)', (_, options) => {
		const { sql, params } = streamQuery(db, alice, options).toSQL();
		const plan = sqlite.prepare(`explain query plan ${sql}`).all(...params) as {
			detail: string;
		}[];
		const details = plan.map((row) => row.detail).join('\n');
		expect(details).toContain('user_items_stream_idx');
		expect(details).not.toContain('TEMP B-TREE');
	});

	it.each([
		['unread', { unreadOnly: true }],
		['all, with score bounds', { scores: { minSignal: 0.5 } }]
	])('finds the tags with items through indexes, scanning nothing (%s)', (_, options) => {
		const { sql, params } = streamTagIdsQuery(db, alice, options).toSQL();
		const plan = sqlite.prepare(`explain query plan ${sql}`).all(...params) as {
			detail: string;
		}[];
		const details = plan.map((row) => row.detail).join('\n');
		// From the user's subscriptions to their sources' items, then to the user's row of each.
		expect(details).toContain('SEARCH subscriptions USING INDEX subscriptions_user_source_idx');
		expect(details).toContain('SEARCH items USING INDEX items_source_published_idx');
		expect(details).toContain('SEARCH user_items USING INDEX sqlite_autoindex_user_items_1');
		expect(details).not.toMatch(/SCAN|user_items_stream_idx/);
	});
});

describe('tag filter', () => {
	function tagged() {
		const tech = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/tech',
			tags: ['Tech']
		});
		const news = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/news',
			tags: ['News']
		});
		// Bob follows the same tech feed under his own tag of the same name.
		subscribe(db, bob, { type: 'rss', url: 'https://example.test/tech', tags: ['Tech'] });
		addItems(db, tech.source.id, [item(1), item(3)]);
		addItems(db, news.source.id, [item(2), item(4)]);
		const tagId = (user: string, name: string) =>
			listTagCounts(db, user).find((t) => t.name === name)!.id;
		return { tech: tagId(alice, 'Tech'), news: tagId(alice, 'News'), bobTech: tagId(bob, 'Tech') };
	}

	it('shows and counts only the items of sources with the tag', () => {
		const { tech, bobTech } = tagged();
		expect(stream(db, alice, { tagId: tech }).map((e) => e.title)).toEqual(['Item 3', 'Item 1']);
		expect(unreadCount(db, alice, { tagId: tech })).toBe(2);
		expect(unreadCount(db, alice)).toBe(4);
		expect(arrivedSince(db, alice, new Date(0), { tagId: tech })).toBe(2);
		// Another user's tag shows nothing.
		expect(stream(db, alice, { tagId: bobTech })).toEqual([]);
		expect(unreadCount(db, alice, { tagId: bobTech })).toBe(0);
	});

	it('offers only the tags with something to show in the view', () => {
		const { tech, news } = tagged();
		subscribe(db, alice, { type: 'rss', url: 'https://example.test/empty', tags: ['Empty'] });
		expect(streamTagIds(db, alice, { unreadOnly: true }).sort()).toEqual([tech, news].sort());
		const [newest] = stream(db, alice, { tagId: tech });
		markAllRead(db, alice, newest!, { tagId: tech });
		expect(streamTagIds(db, alice, { unreadOnly: true })).toEqual([news]);
		expect(streamTagIds(db, alice).sort()).toEqual([tech, news].sort());
		// Unscored items fail every score bound.
		expect(streamTagIds(db, alice, { scores: { minSignal: 0.5 } })).toEqual([]);
		// Bob's tag has his unread items, Alice's reading doesn't change that.
		expect(streamTagIds(db, bob, { unreadOnly: true })).toHaveLength(1);
	});

	it('marks all as read only within the tag', () => {
		const { tech, news } = tagged();
		const [newest] = stream(db, alice, { tagId: tech });
		expect(markAllRead(db, alice, newest!, { tagId: tech })).toBe(2);
		expect(unreadCount(db, alice, { tagId: tech })).toBe(0);
		expect(unreadCount(db, alice, { tagId: news })).toBe(2);
		// Bob's copy of the same items stays unread.
		expect(unreadCount(db, bob)).toBe(2);
	});
});

describe('item state', () => {
	it('only changes the state of items in the user’s own stream', () => {
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, source.id, [item(1)]);
		const itemId = stream(db, alice)[0]!.itemId;

		expect(updateItemState(db, bob, itemId, { starred: true })).toBe(false);
		expect(
			updateItemState(db, alice, itemId, { read: true, starred: true, vote: 1, labels: ['signal'] })
		).toBe(true);
		expect(stream(db, alice, { starredOnly: true })).toMatchObject([
			{ itemId, vote: 1, labels: ['signal'] }
		]);
		expect(stream(db, alice, { unreadOnly: true })).toEqual([]);
	});

	it('keeps a vote with its time, and a reason only on a downvote (SI-544)', () => {
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, source.id, [item(1), item(2)]);
		const [first, second] = stream(db, alice).map((entry) => entry.itemId);
		const monday = new Date('2026-11-09T09:00:00Z');
		const tuesday = new Date('2026-11-10T09:00:00Z');

		updateItemState(db, alice, first!, { vote: 1 }, monday);
		updateItemState(db, alice, second!, { vote: -1, voteReason: 'clickbait' }, tuesday);
		expect(votes(db, alice)).toEqual([
			{ itemId: second, sourceId: source.id, vote: -1, reason: 'clickbait', votedAt: tuesday },
			{ itemId: first, sourceId: source.id, vote: 1, reason: null, votedAt: monday }
		]);
		expect(votes(db, alice, { since: tuesday })).toHaveLength(1);
		expect(votes(db, bob)).toEqual([]);
		expect(getItem(db, alice, second!)).toMatchObject({ vote: -1, voteReason: 'clickbait' });

		// A reason sent after the downvote changes it; on an upvote it is dropped.
		updateItemState(db, alice, second!, { voteReason: 'topic' });
		expect(getItem(db, alice, second!)?.voteReason).toBe('topic');
		updateItemState(db, alice, first!, { voteReason: 'source' });
		expect(getItem(db, alice, first!)?.voteReason).toBeNull();

		// Turning a downvote into an upvote drops the reason; taking it back drops the vote.
		updateItemState(db, alice, second!, { vote: 1 }, tuesday);
		expect(getItem(db, alice, second!)).toMatchObject({ vote: 1, voteReason: null });
		updateItemState(db, alice, first!, { vote: 0 });
		expect(getItem(db, alice, first!)?.vote).toBe(0);
		expect(votes(db, alice).map((v) => v.itemId)).toEqual([second]);
	});

	it('keeps starred items when the user unsubscribes', () => {
		const { source, subscription } = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/feed'
		});
		addItems(db, source.id, [item(1), item(2)]);
		const [newest] = stream(db, alice);
		updateItemState(db, alice, newest!.itemId, { starred: true });
		expect(unsubscribe(db, alice, subscription.id)).toBe(true);
		const kept = sqlite.prepare('select item_id from user_items where user_id = ?').all(alice) as {
			item_id: string;
		}[];
		expect(kept.map((r) => r.item_id)).toEqual([newest!.itemId]);
	});
});

describe('reading', () => {
	it('gives a video’s transcript to its readers only, and says the item has one', () => {
		const { source } = subscribe(db, alice, { type: 'youtube', url: 'https://example.test/yt' });
		subscribe(db, bob, { type: 'rss', url: 'https://example.test/other' });
		addItems(db, source.id, [item(1), item(2)]);
		const [video, described] = stream(db, alice).map((e) => e.itemId);
		db.update(items)
			.set({ text: 'Hello and welcome.', textSource: 'transcript', wordCount: 3 })
			.where(eq(items.id, video!))
			.run();
		db.update(items)
			.set({ text: 'Links and sponsors.', textSource: 'description' })
			.where(eq(items.id, described!))
			.run();

		expect(itemTranscript(db, alice, video!)).toEqual({ text: 'Hello and welcome.', wordCount: 3 });
		expect(getItem(db, alice, video!)?.hasTranscript).toBe(true);
		expect(itemTranscript(db, alice, described!)).toBeNull();
		expect(getItem(db, alice, described!)?.hasTranscript).toBe(false);
		expect(itemTranscript(db, bob, video!)).toBeNull();
	});

	function feedWith(...numbers: number[]) {
		const { source, subscription } = subscribe(db, alice, {
			type: 'rss',
			url: 'https://example.test/feed'
		});
		addItems(
			db,
			source.id,
			numbers.map((n) => item(n))
		);
		return { source, subscription };
	}

	it('round-trips stream cursors and rejects malformed ones', () => {
		const cursor = { publishedAt: at('2026-11-12T08:00:00Z'), itemId: crypto.randomUUID() };
		expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
		for (const bad of [undefined, '', 'abc', '12_', '_id', '1_2_3; drop', '12_a b']) {
			expect(decodeCursor(bad)).toBeUndefined();
		}
	});

	it('returns one item with its content, only to users who have it', () => {
		feedWith(1);
		const itemId = stream(db, alice)[0]!.itemId;
		expect(getItem(db, alice, itemId)).toMatchObject({
			itemId,
			title: 'Item 1',
			content: '<p>Content 1</p>',
			sourceTitle: 'https://example.test/feed'
		});
		expect(getItem(db, bob, itemId)).toBeNull();
	});

	it('marks a batch read and unread, and counts unread items', () => {
		feedWith(1, 2, 3);
		const ids = stream(db, alice).map((e) => e.itemId);
		expect(unreadCount(db, alice)).toBe(3);
		expect(markItemsRead(db, alice, [ids[0]!, ids[1]!, ids[1]!])).toBe(2);
		expect(markItemsRead(db, alice, [ids[0]!])).toBe(0);
		expect(markItemsRead(db, bob, [ids[2]!])).toBe(0);
		expect(unreadCount(db, alice)).toBe(1);
		expect(markItemsRead(db, alice, [ids[0]!], false)).toBe(1);
		expect(unreadCount(db, alice)).toBe(2);
	});

	it('marks all as read up to a cursor and leaves newer items unread', () => {
		feedWith(1, 2, 3, 4);
		const [newest, second] = stream(db, alice);
		expect(
			markAllRead(db, alice, { publishedAt: second!.publishedAt, itemId: second!.itemId })
		).toBe(3);
		expect(stream(db, alice, { unreadOnly: true }).map((e) => e.itemId)).toEqual([newest!.itemId]);
	});

	it('leaves an item unread that arrived after the page loaded, even when backdated', () => {
		const { source } = feedWith(2, 3, 4);
		// The page loaded after these three arrived.
		sqlite.prepare('update user_items set created_at = ? where user_id = ?').run(1_000, alice);
		const loadedAt = new Date(2_000);
		const [newest] = stream(db, alice);
		// A late item, dated before everything on the page, arrives behind the pill.
		addItems(db, source.id, [item(1)]);
		const late = stream(db, alice).find((e) => e.title === 'Item 1')!;

		expect(markAllRead(db, alice, newest!, { arrivedBy: loadedAt })).toBe(3);
		expect(stream(db, alice, { unreadOnly: true }).map((e) => e.itemId)).toEqual([late.itemId]);
	});

	it('counts items by arrival, not by publish date', () => {
		const { source } = feedWith(5);
		const since = new Date(Date.now() + 1);
		expect(arrivedSince(db, alice, since)).toBe(0);
		sqlite.prepare('update user_items set created_at = ? where user_id = ?').run(0, alice);
		// An old item delivered late still counts as new.
		addItems(db, source.id, [item(1)]);
		expect(arrivedSince(db, alice, new Date(1))).toBe(1);
	});

	it('announces new items to every subscriber who has not paused the source', () => {
		const { source } = feedWith();
		const carol = createUser(db, 'carol');
		subscribe(db, bob, { type: 'rss', url: 'https://example.test/feed' });
		const paused = subscribe(db, carol, { type: 'rss', url: 'https://example.test/feed' });
		updateSubscription(db, carol, paused.subscription.id, { paused: true });

		const heard: ItemsArrived[] = [];
		const listener = (event: ItemsArrived) => heard.push(event);
		streamEvents.on('items', listener);
		try {
			addItems(db, source.id, [item(1), item(2)]);
			addItems(db, source.id, [item(2)]);
		} finally {
			streamEvents.off('items', listener);
		}
		expect(heard).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ userId: alice, count: 2 }),
				expect.objectContaining({ userId: bob, count: 2 })
			])
		);
		expect(heard).toHaveLength(2);
		// The new items themselves, for the push notifications when no pipeline runs (SI-583).
		expect(heard[0]?.itemIds).toHaveLength(2);
	});

	it('stores reading preferences and keeps other keys', () => {
		expect(readingPreferences(db, alice)).toEqual({
			markReadOn: 'open',
			hideShorts: false,
			hideLive: false,
			dateFormat: 'auto'
		});
		sqlite
			.prepare('insert into user_settings (user_id, preferences) values (?, ?)')
			.run(alice, JSON.stringify({ other: 1 }));
		expect(updateReadingPreferences(db, alice, { markReadOn: 'scroll' })).toEqual({
			markReadOn: 'scroll',
			hideShorts: false,
			hideLive: false,
			dateFormat: 'auto'
		});
		const row = sqlite
			.prepare('select preferences from user_settings where user_id = ?')
			.get(alice) as {
			preferences: string;
		};
		expect(JSON.parse(row.preferences)).toEqual({
			other: 1,
			markReadOn: 'scroll',
			hideShorts: false,
			hideLive: false,
			dateFormat: 'auto'
		});
		expect(readingPreferences(db, bob)).toEqual({
			markReadOn: 'open',
			hideShorts: false,
			hideLive: false,
			dateFormat: 'auto'
		});
	});

	it('stores the date format and ignores unknown values', () => {
		expect(updateReadingPreferences(db, alice, { dateFormat: 'eu' }).dateFormat).toBe('eu');
		expect(readingPreferences(db, alice).markReadOn).toBe('open');
		sqlite
			.prepare('update user_settings set preferences = ? where user_id = ?')
			.run(JSON.stringify({ dateFormat: 'martian' }), alice);
		expect(readingPreferences(db, alice).dateFormat).toBe('auto');
	});
});

describe('retention', () => {
	it('prunes old content but keeps starred items and recent ones', () => {
		const now = at('2026-11-12T00:00:00Z');
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, source.id, [
			item(1, new Date(now.getTime() - 200 * day)),
			item(2, new Date(now.getTime() - 120 * day)),
			item(3, new Date(now.getTime() - 10 * day))
		]);
		const starred = stream(db, alice).find((e) => e.title === 'Item 2')!;
		updateItemState(db, alice, starred.itemId, { starred: true });

		expect(pruneItemContent(db, { now })).toBe(1);
		const content = Object.fromEntries(
			db
				.select({ title: items.title, content: items.content })
				.from(items)
				.all()
				.map((r) => [r.title, r.content])
		);
		expect(content).toEqual({
			'Item 1': null,
			'Item 2': '<p>Content 2</p>',
			'Item 3': '<p>Content 3</p>'
		});
		expect(db.select().from(items).where(eq(items.title, 'Item 1')).get()?.contentPrunedAt).toEqual(
			now
		);
	});
});
