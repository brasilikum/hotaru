import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { feedTokens, users } from '../db/schema.ts';
import {
	feedToken,
	FEED_TOKEN_PREFIX,
	revokeFeedToken,
	rotateFeedToken,
	verifyFeedToken
} from './feed-tokens.ts';
import {
	addItems,
	decodeStarredCursor,
	encodeStarredCursor,
	starred,
	starredCount,
	starredQuery,
	stream,
	updateItemState,
	type NewItem
} from './items.ts';
import { parseFeedDocument } from '../feeds/parse.ts';
import { subscribe, unsubscribe, updateSubscription } from './sources.ts';
import { starredAtom, starredFeedEntries } from './starred-feed.ts';
import { createUser, testDb } from './test-db.ts';

const item = (n: number, extra: Partial<NewItem> = {}): NewItem => ({
	guid: `item-${n}`,
	url: `https://example.test/${n}`,
	title: `Item ${n}`,
	content: `<p>Content ${n}</p>`,
	publishedAt: new Date(Date.UTC(2026, 10, n)),
	...extra
});

const at = (minute: number) => new Date(Date.UTC(2026, 10, 13, 12, minute));

let db: Db;
let sqlite: ReturnType<typeof testDb>['sqlite'];
let alice: string;
let bob: string;

beforeEach(() => {
	({ db, sqlite } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

/** Alice follows a feed with items 1–n; returns their IDs by number. */
function feed(n: number) {
	const { source, subscription } = subscribe(db, alice, {
		type: 'rss',
		url: 'https://example.test/feed'
	});
	addItems(
		db,
		source.id,
		Array.from({ length: n }, (_, i) => item(i + 1))
	);
	const ids = Object.fromEntries(
		stream(db, alice).map((e) => [Number(e.title.slice(5)), e.itemId])
	);
	return { source, subscription, ids: ids as Record<number, string> };
}

describe('starred view', () => {
	it('lists starred items by when they were starred, not when published', () => {
		const { ids } = feed(3);
		updateItemState(db, alice, ids[3]!, { starred: true }, at(1));
		updateItemState(db, alice, ids[1]!, { starred: true }, at(2));

		expect(starred(db, alice).map((e) => e.title)).toEqual(['Item 1', 'Item 3']);
		expect(starredCount(db, alice)).toBe(2);
		expect(starred(db, bob)).toEqual([]);
	});

	it('keeps the first star time when an item is starred again', () => {
		const { ids } = feed(2);
		updateItemState(db, alice, ids[1]!, { starred: true }, at(1));
		updateItemState(db, alice, ids[2]!, { starred: true }, at(2));
		updateItemState(db, alice, ids[1]!, { starred: true }, at(3));

		const [first, second] = starred(db, alice);
		expect(first!.title).toBe('Item 2');
		expect(second!.starredAt).toEqual(at(1));

		// Unstarring and starring again is a new star.
		updateItemState(db, alice, ids[1]!, { starred: false }, at(4));
		updateItemState(db, alice, ids[1]!, { starred: true }, at(5));
		expect(starred(db, alice)[0]!.starredAt).toEqual(at(5));
	});

	it('keeps items of paused and unfollowed sources', () => {
		const { subscription, ids } = feed(2);
		updateItemState(db, alice, ids[1]!, { starred: true }, at(1));
		updateSubscription(db, alice, subscription.id, { paused: true });
		expect(starred(db, alice)).toHaveLength(1);

		unsubscribe(db, alice, subscription.id);
		expect(starred(db, alice)).toMatchObject([
			{ title: 'Item 1', sourceTitle: expect.any(String) }
		]);
	});

	it('pages with a cursor through items starred at the same time', () => {
		const { ids } = feed(5);
		for (const id of Object.values(ids)) updateItemState(db, alice, id, { starred: true }, at(1));

		const seen: string[] = [];
		let after;
		for (let page = 0; page < 5; page++) {
			const entries = starred(db, alice, { limit: 2, after });
			seen.push(...entries.map((e) => e.title));
			if (entries.length < 2) break;
			after = decodeStarredCursor(encodeStarredCursor(entries.at(-1)!));
		}
		expect(seen.sort()).toEqual(['Item 1', 'Item 2', 'Item 3', 'Item 4', 'Item 5']);
	});

	it.each([
		['first page', {}],
		['next page', { after: { starredAt: new Date(), itemId: 'x' } }]
	])('uses the starred index without sorting (%s)', (_, options) => {
		const { sql, params } = starredQuery(db, alice, options).toSQL();
		const plan = sqlite.prepare(`explain query plan ${sql}`).all(...params) as {
			detail: string;
		}[];
		const details = plan.map((row) => row.detail).join('\n');
		expect(details).toContain('user_items_starred_idx');
		expect(details).not.toContain('TEMP B-TREE');
	});
});

describe('feed tokens', () => {
	it('stores only a hash and identifies the owner', () => {
		const { token, record } = rotateFeedToken(db, alice, 'starred');
		expect(token).toMatch(new RegExp(`^${FEED_TOKEN_PREFIX}[\\w-]{43}$`));
		expect(record.prefix).toBe(token.slice(0, FEED_TOKEN_PREFIX.length + 6));
		expect(JSON.stringify(db.select().from(feedTokens).all())).not.toContain(token);

		expect(verifyFeedToken(db, 'starred', token)).toEqual({ userId: alice });
		expect(verifyFeedToken(db, 'starred', token + 'x')).toBeNull();
		expect(verifyFeedToken(db, 'starred', 'hotaru_nonsense')).toBeNull();
		expect(feedToken(db, alice, 'starred')).toMatchObject({ id: record.id, prefix: record.prefix });
		expect(feedToken(db, bob, 'starred')).toBeNull();
	});

	it('invalidates the old URL when rotated, and all of them when turned off', () => {
		const first = rotateFeedToken(db, alice, 'starred');
		const second = rotateFeedToken(db, alice, 'starred');
		expect(second.token).not.toBe(first.token);
		expect(verifyFeedToken(db, 'starred', first.token)).toBeNull();
		expect(verifyFeedToken(db, 'starred', second.token)).toEqual({ userId: alice });
		expect(db.select().from(feedTokens).all()).toHaveLength(1);

		expect(revokeFeedToken(db, alice, 'starred')).toBe(true);
		expect(revokeFeedToken(db, alice, 'starred')).toBe(false);
		expect(verifyFeedToken(db, 'starred', second.token)).toBeNull();
	});

	it('rejects tokens of inactive users', () => {
		const { token } = rotateFeedToken(db, bob, 'starred');
		db.update(users).set({ status: 'suspended' }).where(eq(users.id, bob)).run();
		expect(verifyFeedToken(db, 'starred', token)).toBeNull();
	});

	it('records when a reader last fetched the feed, at most once a minute', () => {
		const { token } = rotateFeedToken(db, alice, 'starred');
		const now = at(0);
		verifyFeedToken(db, 'starred', token, now);
		verifyFeedToken(db, 'starred', token, new Date(now.getTime() + 30_000));
		expect(feedToken(db, alice, 'starred')!.lastUsedAt).toEqual(now);
	});
});

describe('starred feed', () => {
	const options = {
		id: 'urn:hotaru:starred:alice',
		selfUrl: 'https://hotaru.test/feeds/starred/hotaru_feed_abc?x=1&y=2',
		viewUrl: 'https://hotaru.test/?show=starred',
		itemUrl: (id: string) => `https://hotaru.test/items/${id}`
	};

	it('dates entries by star time and escapes text, attributes and HTML content', () => {
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, source.id, [
			item(1, {
				title: 'Tom & Jerry <3 "quotes"\u0001',
				author: 'A & B',
				excerpt: 'Short & sweet',
				content: '<p>Fish &amp; chips</p>'
			}),
			item(2, { url: null, content: null })
		]);
		const [two, one] = stream(db, alice);
		updateItemState(db, alice, one!.itemId, { starred: true }, at(1));
		updateItemState(db, alice, two!.itemId, { starred: true }, at(2));

		const xml = starredAtom(starredFeedEntries(db, alice), options);

		expect(xml).toContain('href="https://hotaru.test/feeds/starred/hotaru_feed_abc?x=1&amp;y=2"');
		expect(xml).toContain(`<updated>${at(2).toISOString()}</updated>`);
		expect(xml).not.toContain('<published>');
		expect(xml).toContain('<title type="text">Tom &amp; Jerry &lt;3 &quot;quotes&quot;</title>');
		expect(xml).toContain('<author><name>A &amp; B</name></author>');
		expect(xml).toContain('<content type="html">&lt;p&gt;Fish &amp;amp; chips&lt;/p&gt;</content>');
		// An item without a URL links to the reader view in the app.
		expect(xml).toContain(`href="https://hotaru.test/items/${two!.itemId}"`);
		expect(xml.indexOf(two!.itemId)).toBeLessThan(xml.indexOf(one!.itemId));
	});

	it('reads back through a feed parser, dated by star time', () => {
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, source.id, [item(1, { title: 'Fish & chips', author: 'A & B' })]);
		const [entry] = stream(db, alice);
		updateItemState(db, alice, entry!.itemId, { starred: true }, at(7));

		const xml = starredAtom(starredFeedEntries(db, alice), options);
		const parsed = parseFeedDocument(xml, { feedUrl: options.selfUrl, fetchedAt: new Date() });

		expect(parsed.format).toBe('atom');
		expect(parsed.items).toMatchObject([
			{
				guid: `urn:uuid:${entry!.itemId}`,
				title: 'Fish & chips',
				url: 'https://example.test/1',
				author: 'A & B',
				content: '<p>Content 1</p>',
				// Published long before; the feed dates it when it was starred.
				publishedAt: at(7)
			}
		]);
	});

	it('is a valid, empty feed with nothing starred', () => {
		const xml = starredAtom(starredFeedEntries(db, alice), options);
		expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
		expect(xml).not.toContain('<entry>');
	});
});
