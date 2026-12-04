import { eq, sql } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, sources } from '../db/schema.ts';
import { addItems, updateItemState, type NewItem } from './items.ts';
import { pruneItemContent } from './retention.ts';
import {
	searchItems,
	searchPageQuery,
	textParts,
	toMatchQuery,
	type SearchOptions
} from './search.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let sqlite: ReturnType<typeof testDb>['sqlite'];
let alice: string;
let bob: string;

beforeEach(() => {
	({ db, sqlite } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

const item = (n: number, extra: Partial<NewItem> = {}): NewItem => ({
	guid: `item-${n}`,
	url: `https://example.test/${n}`,
	title: `Item ${n}`,
	content: `<p>Content ${n}</p>`,
	publishedAt: new Date(Date.UTC(2026, 10, n)),
	...extra
});

/** The user follows a source and it delivers the items. Returns the source ID. */
function feed(userId: string, url: string, list: NewItem[], type: 'rss' | 'youtube' = 'rss') {
	const { source } = subscribe(db, userId, { type, url });
	addItems(db, source.id, list);
	return source.id;
}

const titles = (query: string, options: Partial<SearchOptions> = {}, userId = alice) =>
	searchItems(db, userId, { query, ...options }).map((r) => r.title);

const idOf = (guid: string) =>
	db.select({ id: items.id }).from(items).where(eq(items.guid, guid)).get()!.id;

describe('toMatchQuery', () => {
	it.each([
		['svelte', '"svelte"*'],
		['svelte ', '"svelte"'],
		['svelte kit', '"svelte" AND "kit"*'],
		['"server side" rendering', '"server side" AND "rendering"*'],
		['"server side"', '"server side"'],
		['rust -game', '"rust" NOT "game"'],
		['title:svelte', 'title : "svelte"*'],
		['re:invent', '"re:invent"*'],
		['type* script', '"type"* AND "script"*'],
		['say "hi', '"say" AND "hi"'],
		['AND OR NOT', '"AND" AND "OR" AND "NOT"*'],
		['quote" inside', '"quote""" AND "inside"*']
	])('%s → %s', (input, expected) => {
		expect(toMatchQuery(input)).toBe(expected);
	});

	it.each(['', '   ', '-alone', '!!! ...', '""'])('has nothing to search in %j', (input) => {
		expect(toMatchQuery(input)).toBeNull();
	});

	it('never produces a query FTS5 rejects', () => {
		feed(alice, 'https://example.test/feed', [item(1)]);
		for (const input of ['(a', 'a)', 'a:b:c', '*', 'a*b', '"', 'NEAR(a b)', '^a', 'a + b', '{x}']) {
			expect(() => searchItems(db, alice, { query: input })).not.toThrow();
		}
	});
});

describe('textParts', () => {
	it('splits marked text into plain and matching parts', () => {
		expect(textParts('a \u0002b\u0003 c')).toEqual([
			{ text: 'a ', match: false },
			{ text: 'b', match: true },
			{ text: ' c', match: false }
		]);
		expect(textParts(null)).toEqual([]);
	});
});

describe('searchItems', () => {
	it('finds items by title, text, author and source name, best match first', () => {
		feed(alice, 'https://svelte.test/feed', [
			item(1, { title: 'Runes in depth', content: '<p>Signals and <b>Svelte</b> 5</p>' }),
			item(2, { title: 'Svelte 5 is out', content: '<p>The release</p>' }),
			item(3, { title: 'Other', author: 'Rich Harris' })
		]);
		db.update(sources).set({ title: 'Firefly Notes' }).run();

		expect(titles('svelte')).toEqual(['Svelte 5 is out', 'Runes in depth']);
		expect(titles('harris')).toEqual(['Other']);
		expect(titles('firefly')).toHaveLength(3);
		expect(titles('svelte', { sort: 'newest' })).toEqual(['Svelte 5 is out', 'Runes in depth']);
	});

	it('indexes text, not markup, and ignores accents and case', () => {
		feed(alice, 'https://example.test/feed', [
			item(1, { content: '<p class="lead">Café <a href="https://x.test">Müller</a></p>' })
		]);
		expect(titles('cafe muller')).toEqual(['Item 1']);
		expect(titles('lead')).toEqual([]);
		expect(titles('href')).toEqual([]);
	});

	it('highlights the title and gives a snippet of the text', () => {
		feed(alice, 'https://example.test/feed', [
			item(1, {
				title: 'Search with <FTS5>',
				content: `<p>${'Filler words here. '.repeat(30)}SQLite FTS5 makes search fast.</p>`
			})
		]);
		const [result] = searchItems(db, alice, { query: 'fts5' });
		expect(result!.titleParts).toEqual([
			{ text: 'Search with <', match: false },
			{ text: 'FTS5', match: true },
			{ text: '>', match: false }
		]);
		expect(result!.snippet.filter((p) => p.match)).toEqual([{ text: 'FTS5', match: true }]);
		expect(result!.snippet[0]!.text.startsWith('…')).toBe(true);
	});

	it('only searches the user’s own items', () => {
		feed(alice, 'https://a.test/feed', [item(1, { title: 'Secret plans' })]);
		feed(bob, 'https://b.test/feed', [item(2, { title: 'Other plans' })]);
		expect(titles('plans', {}, alice)).toEqual(['Secret plans']);
		expect(titles('plans', {}, bob)).toEqual(['Other plans']);
	});

	it('filters by source, type, date, starred and read state', () => {
		const blog = feed(alice, 'https://blog.test/feed', [
			item(1, { title: 'Hotaru one' }),
			item(2, { title: 'Hotaru two' }),
			item(3, { title: 'Hotaru three' })
		]);
		feed(
			alice,
			'https://www.youtube.com/feeds/videos.xml?channel_id=UC1',
			[item(4, { guid: 'yt:video:4', title: 'Hotaru video' })],
			'youtube'
		);
		updateItemState(db, alice, idOf('item-1'), { starred: true });
		updateItemState(db, alice, idOf('item-2'), { read: true });

		expect(titles('hotaru', { sourceId: blog, sort: 'newest' })).toEqual([
			'Hotaru three',
			'Hotaru two',
			'Hotaru one'
		]);
		expect(titles('hotaru', { type: 'video' })).toEqual(['Hotaru video']);
		expect(titles('hotaru', { type: 'article' })).toHaveLength(3);
		expect(
			titles('hotaru', {
				from: new Date(Date.UTC(2026, 10, 2)),
				to: new Date(Date.UTC(2026, 10, 4)),
				sort: 'newest'
			})
		).toEqual(['Hotaru three', 'Hotaru two']);
		expect(titles('hotaru', { starred: true })).toEqual(['Hotaru one']);
		expect(titles('hotaru', { read: true })).toEqual(['Hotaru two']);
		expect(titles('hotaru', { read: false })).toHaveLength(3);
	});

	it('pages with limit and offset', () => {
		feed(
			alice,
			'https://example.test/feed',
			Array.from({ length: 5 }, (_, i) => item(i + 1, { title: `Page ${i + 1}` }))
		);
		const first = titles('page', { sort: 'newest', limit: 2 });
		const second = titles('page', { sort: 'newest', limit: 2, offset: 2 });
		expect(first).toEqual(['Page 5', 'Page 4']);
		expect(second).toEqual(['Page 3', 'Page 2']);
	});

	it.each([
		['relevance', {}, 'SCAN items_fts VIRTUAL TABLE', 'items_search_rowid_idx'],
		[
			'relevance, narrow filter',
			{ sourceId: 'x' },
			'SCAN items_fts VIRTUAL TABLE',
			'LIST SUBQUERY'
		],
		['newest', { sort: 'newest', read: false }, 'user_items_stream_idx', 'LIST SUBQUERY']
	] as const)('hands the %s order to an index, not a sort', (_, options, first, second) => {
		feed(alice, 'https://example.test/feed', [item(1)]);
		const query = searchPageQuery(db, alice, '"x"', { query: 'x', ...options });
		const { sql: text, params } = new SQLiteSyncDialect().sqlToQuery(query);
		const plan = sqlite.prepare(`explain query plan ${text}`).all(...params) as {
			detail: string;
		}[];
		const details = plan.map((row) => row.detail).join('\n');
		expect(plan[0]!.detail).toContain(first);
		expect(details).toContain(second);
		expect(details).not.toContain('TEMP B-TREE');
	});

	it('skips ranking when no item passes the filters', () => {
		feed(alice, 'https://example.test/feed', [item(1, { title: 'Unread one' })]);
		const query = searchPageQuery(db, alice, '"unread"', { query: 'unread', read: true });
		expect(new SQLiteSyncDialect().sqlToQuery(query).sql).not.toContain('items_fts');
		expect(titles('unread', { read: true })).toEqual([]);
	});
});

describe('index sync', () => {
	const indexed = () =>
		(sqlite.prepare('select count(*) n from items_fts').get() as { n: number }).n;

	it('indexes new items, and a refetch adds nothing twice', () => {
		const sourceId = feed(alice, 'https://example.test/feed', [item(1), item(2)]);
		addItems(db, sourceId, [item(1), item(2), item(3)]);
		expect(indexed()).toBe(3);
		const rowids = db.select({ r: items.searchRowid }).from(items).all();
		expect(new Set(rowids.map((r) => r.r)).size).toBe(3);
	});

	it('follows changes to the title and content, and content pruned by retention', () => {
		feed(alice, 'https://example.test/feed', [
			item(1, { title: 'Before', excerpt: 'Short teaser', content: '<p>Long original body</p>' })
		]);
		db.update(items).set({ title: 'After', content: '<p>Full extracted article</p>' }).run();
		expect(titles('before')).toEqual([]);
		expect(titles('after extracted')).toEqual(['After']);

		pruneItemContent(db, { now: new Date(Date.UTC(2028, 0, 1)) });
		expect(titles('extracted')).toEqual([]);
		expect(titles('teaser')).toEqual(['After']);
	});

	it('follows a renamed source', () => {
		feed(alice, 'https://example.test/feed', [item(1)]);
		db.update(sources).set({ title: 'Firefly Weekly' }).run();
		expect(titles('firefly')).toEqual(['Item 1']);
		db.update(sources).set({ title: 'Glowworm Daily' }).run();
		expect(titles('firefly')).toEqual([]);
		expect(titles('glowworm')).toEqual(['Item 1']);
	});

	it('drops deleted items, also when their source is deleted', () => {
		const sourceId = feed(alice, 'https://example.test/feed', [item(1), item(2)]);
		db.delete(items).where(eq(items.guid, 'item-1')).run();
		expect(indexed()).toBe(1);
		db.delete(sources).where(eq(sources.id, sourceId)).run();
		expect(indexed()).toBe(0);
	});

	it('keeps the index consistent', () => {
		feed(alice, 'https://example.test/feed', [item(1), item(2)]);
		db.update(items).set({ content: '<p>changed</p>' }).run();
		db.delete(items).where(eq(items.guid, 'item-2')).run();
		expect(() =>
			db.run(sql`insert into items_fts(items_fts, rank) values ('integrity-check', 1)`)
		).not.toThrow();
	});
});
