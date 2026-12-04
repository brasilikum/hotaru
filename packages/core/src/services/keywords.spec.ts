import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, keywords } from '../db/schema.ts';
import { addItems, markAllRead, stream, streamQuery, unreadCount } from './items.ts';
import {
	assignKeywords,
	createKeyword,
	deleteKeyword,
	getKeyword,
	KeywordError,
	keywordsOfItem,
	keywordVocabulary,
	listKeywords,
	MAX_ITEM_KEYWORDS,
	mergeKeywords,
	normalizeKeyword,
	updateKeyword
} from './keywords.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let sqlite: ReturnType<typeof testDb>['sqlite'];
let alice: string;
let bob: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));

beforeEach(() => {
	({ db, sqlite } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

/** A feed alice (and bob) follow with `count` items. Returns the item IDs, oldest first. */
function feed(count: number, users = [alice]) {
	let sourceId = '';
	for (const user of users)
		sourceId = subscribe(db, user, { type: 'rss', url: 'https://example.test/feed' }).source.id;
	addItems(
		db,
		sourceId,
		Array.from({ length: count }, (_, i) => ({
			guid: `g${i}`,
			title: `Item ${i + 1}`,
			publishedAt: new Date(Date.UTC(2026, 10, 1 + i))
		}))
	);
	return Array.from(
		{ length: count },
		(_, i) =>
			db
				.select({ id: items.id })
				.from(items)
				.where(eq(items.guid, `g${i}`))
				.get()!.id
	);
}

const names = (userId: string, itemId: string) =>
	keywordsOfItem(db, userId, itemId).map((k) => k.name);

describe('normalizeKeyword', () => {
	it.each([
		['  Climate   policy ', 'Climate policy'],
		['#Svelte', 'Svelte'],
		['"Apple".', 'Apple'],
		['a, b', ''],
		['   ', ''],
		['x'.repeat(60), 'x'.repeat(40)]
	])('%j → %j', (input, expected) => expect(normalizeKeyword(input)).toBe(expected));
});

describe('assignKeywords', () => {
	it('creates new keywords and reuses existing ones, ignoring case', () => {
		const [one, two] = feed(2);
		assignKeywords(db, alice, one!, ['Svelte', 'JavaScript'], NOW);
		assignKeywords(db, alice, two!, ['svelte', 'Runes'], NOW);

		expect(names(alice, two!)).toEqual(['Runes', 'Svelte']);
		expect(listKeywords(db, alice).map((k) => [k.name, k.itemCount])).toEqual([
			['JavaScript', 1],
			['Runes', 1],
			['Svelte', 2]
		]);
	});

	it('replaces what an earlier run gave, and runs again harmlessly', () => {
		const [id] = feed(1);
		assignKeywords(db, alice, id!, ['Svelte', 'React'], NOW);
		assignKeywords(db, alice, id!, ['Svelte'], NOW);
		assignKeywords(db, alice, id!, ['Svelte'], NOW);
		expect(names(alice, id!)).toEqual(['Svelte']);
		// React stays as a keyword: a weight the user set on it must not vanish.
		expect(listKeywords(db, alice).map((k) => k.name)).toEqual(['React', 'Svelte']);
	});

	it('keeps at most five, without duplicates or empty names', () => {
		const [id] = feed(1);
		assignKeywords(db, alice, id!, ['A', 'a', ' ', 'B', 'C', 'D', 'E', 'F'], NOW);
		expect(names(alice, id!)).toHaveLength(MAX_ITEM_KEYWORDS);
	});

	it('never gives a paused keyword, and items keep the paused ones they have', () => {
		const [one, two] = feed(2);
		assignKeywords(db, alice, one!, ['Crypto'], NOW);
		const crypto = listKeywords(db, alice)[0]!;
		updateKeyword(db, alice, crypto.id, { paused: true });

		assignKeywords(db, alice, two!, ['crypto', 'Bitcoin'], NOW);
		expect(names(alice, two!)).toEqual(['Bitcoin']);
		assignKeywords(db, alice, one!, ['Bitcoin'], NOW);
		expect(names(alice, one!)).toEqual(['Bitcoin', 'Crypto']);
	});

	it('keeps each user’s keywords apart', () => {
		const [id] = feed(1, [alice, bob]);
		assignKeywords(db, alice, id!, ['Svelte'], NOW);
		assignKeywords(db, bob, id!, ['Frontend'], NOW);
		expect(names(alice, id!)).toEqual(['Svelte']);
		expect(names(bob, id!)).toEqual(['Frontend']);
		expect(listKeywords(db, bob).map((k) => k.name)).toEqual(['Frontend']);
	});

	it('does nothing for an item that isn’t in the user’s stream', () => {
		const [id] = feed(1, [bob]);
		expect(assignKeywords(db, alice, id!, ['Svelte'], NOW)).toEqual([]);
		expect(listKeywords(db, alice)).toEqual([]);
	});
});

describe('keywordVocabulary', () => {
	it('offers the most used keywords that aren’t paused, sorted by name', () => {
		const ids = feed(3);
		for (const id of ids) assignKeywords(db, alice, id, ['Svelte'], NOW);
		assignKeywords(db, alice, ids[0]!, ['Svelte', 'apple', 'Zig'], NOW);
		const zig = listKeywords(db, alice).find((k) => k.name === 'Zig')!;
		updateKeyword(db, alice, zig.id, { paused: true });

		expect(keywordVocabulary(db, alice)).toEqual(['apple', 'Svelte']);
		expect(keywordVocabulary(db, alice, 1)).toEqual(['Svelte']);
	});
});

describe('managing keywords', () => {
	it('creates a keyword with a weight before any item has it', () => {
		const crypto = createKeyword(db, alice, { name: 'Crypto', weight: -80 });
		expect(crypto).toMatchObject({ name: 'Crypto', weight: -80, paused: false, itemCount: 0 });
		expect(() => createKeyword(db, alice, { name: 'crypto' })).toThrow(KeywordError);
		expect(() => createKeyword(db, alice, { name: 'X', weight: 101 })).toThrow(/−100 to \+100/);
	});

	it('changes the weight and the pause; the weight is a whole number in range', () => {
		const { id } = createKeyword(db, alice, { name: 'Svelte' });
		expect(updateKeyword(db, alice, id, { weight: 42.6 }).weight).toBe(43);
		expect(updateKeyword(db, alice, id, { paused: true })).toMatchObject({
			weight: 43,
			paused: true
		});
		expect(() => updateKeyword(db, alice, id, { weight: -101 })).toThrow(KeywordError);
	});

	it('renames, and asks before merging into a keyword that has the name', () => {
		const [id] = feed(1);
		assignKeywords(db, alice, id!, ['Svelte', 'SvelteKit'], NOW);
		const [svelte, kit] = listKeywords(db, alice);
		expect(updateKeyword(db, alice, svelte!.id, { name: 'svelte' }).name).toBe('svelte');

		let conflict: KeywordError | undefined;
		try {
			updateKeyword(db, alice, kit!.id, { name: 'SVELTE' });
		} catch (e) {
			conflict = e as KeywordError;
		}
		expect(conflict).toMatchObject({ kind: 'conflict', conflict: { id: svelte!.id } });

		const merged = updateKeyword(db, alice, kit!.id, { name: 'Svelte', merge: true });
		expect(merged).toMatchObject({ id: svelte!.id, name: 'Svelte', itemCount: 1 });
		expect(names(alice, id!)).toEqual(['Svelte']);
	});

	it('merges keywords: their items get the merged one, which keeps its weight', () => {
		const [one, two] = feed(2);
		assignKeywords(db, alice, one!, ['AI'], NOW);
		assignKeywords(db, alice, two!, ['Artificial intelligence', 'AI'], NOW);
		const [ai, long] = listKeywords(db, alice);
		updateKeyword(db, alice, ai!.id, { weight: 60 });

		const merged = mergeKeywords(db, alice, [long!.id, ai!.id], 'AI');
		expect(merged).toMatchObject({ id: ai!.id, name: 'AI', weight: 60, itemCount: 2 });
		expect(listKeywords(db, alice)).toHaveLength(1);
	});

	it('deletes a keyword from every item, and only the user’s own', () => {
		const [id] = feed(1, [alice, bob]);
		assignKeywords(db, alice, id!, ['Svelte'], NOW);
		const svelte = listKeywords(db, alice)[0]!;
		expect(deleteKeyword(db, bob, svelte.id)).toBe(false);
		expect(deleteKeyword(db, alice, svelte.id)).toBe(true);
		expect(names(alice, id!)).toEqual([]);
		expect(getKeyword(db, alice, svelte.id)).toBeUndefined();
	});

	it('finds keywords by part of their name', () => {
		createKeyword(db, alice, { name: 'Svelte' });
		createKeyword(db, alice, { name: 'SvelteKit' });
		createKeyword(db, alice, { name: 'React' });
		expect(listKeywords(db, alice, { query: 'VELTE' }).map((k) => k.name)).toEqual([
			'Svelte',
			'SvelteKit'
		]);
	});
});

describe('the stream and keywords', () => {
	it('shows an item’s keywords, most wanted first, and filters by one', () => {
		const [one, two] = feed(2);
		assignKeywords(db, alice, one!, ['Svelte', 'Runes'], NOW);
		assignKeywords(db, alice, two!, ['React'], NOW);
		const runes = listKeywords(db, alice).find((k) => k.name === 'Runes')!;
		updateKeyword(db, alice, runes.id, { weight: 50 });

		const entries = stream(db, alice);
		expect(entries.find((e) => e.itemId === one)?.keywords).toEqual([
			{ id: runes.id, name: 'Runes', weight: 50, paused: false },
			expect.objectContaining({ name: 'Svelte', weight: 0, paused: false })
		]);
		expect(stream(db, alice, { keywordId: runes.id }).map((e) => e.itemId)).toEqual([one]);
		expect(unreadCount(db, alice, { keywordId: runes.id })).toBe(1);

		expect(markAllRead(db, alice, undefined, { keywordId: runes.id, now: NOW })).toBe(1);
		expect(unreadCount(db, alice)).toBe(1);
	});

	it('filters by keyword with one key lookup per row', () => {
		const { sql, params } = streamQuery(db, alice, { keywordId: 'x' }).toSQL();
		const details = (
			sqlite.prepare(`explain query plan ${sql}`).all(...params) as { detail: string }[]
		)
			.map((row) => row.detail)
			.join('\n');
		expect(details).toContain('user_items_stream_idx');
		expect(details).toMatch(
			/SEARCH item_keywords USING (COVERING INDEX|PRIMARY KEY|INDEX sqlite_autoindex_item_keywords_1)/
		);
		expect(details).not.toContain('SCAN item_keywords');
	});

	it('deletes a user’s keywords with the user', () => {
		const [id] = feed(1);
		assignKeywords(db, alice, id!, ['Svelte'], NOW);
		sqlite.prepare('delete from users where id = ?').run(alice);
		expect(db.select().from(keywords).all()).toEqual([]);
	});
});
