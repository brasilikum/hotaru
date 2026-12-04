// Sorting and filtering the stream by the gate's scores (SI-541). docs/scores.md
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, userItems } from '../db/schema.ts';
import {
	addItems,
	arrivedSince,
	cursorAfter,
	decodeCursor,
	encodeCursor,
	markAllRead,
	stream,
	unreadCount,
	type StreamOptions,
	type StreamSort
} from './items.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

type Scores = { signal: number | null; facts: number | null; hype: number | null };

let db: Db;
let alice: string;

/** Items 1–n, item n the newest, with the given scores. Returns the item IDs in order. */
function seed(scores: Scores[], feed = 'a', userId = alice) {
	const { source } = subscribe(db, userId, { type: 'rss', url: `https://example.test/${feed}` });
	addItems(
		db,
		source.id,
		scores.map((_, i) => ({
			guid: `${feed}${i}`,
			title: `Item ${i + 1}`,
			publishedAt: new Date(Date.UTC(2026, 10, 1 + i))
		}))
	);
	return scores.map((score, i) => {
		const id = db
			.select({ id: items.id })
			.from(items)
			.where(eq(items.guid, `${feed}${i}`))
			.get()!.id;
		const judged = score.signal !== null || score.facts !== null || score.hype !== null;
		db.update(userItems)
			.set({ ...score, gate: judged ? 'passed' : null, gateReason: judged ? 'worth' : null })
			.where(and(eq(userItems.userId, userId), eq(userItems.itemId, id)))
			.run();
		return id;
	});
}

const titles = (options: StreamOptions = {}) =>
	stream(db, alice, options).map((item) => item.title);

/** Every page of a sorted stream, two at a time, through encoded cursors. */
function pages(sort: StreamSort, options: StreamOptions = {}) {
	const seen: string[] = [];
	let after: StreamOptions['after'];
	for (let page = 0; page < 10; page++) {
		const entries = stream(db, alice, { ...options, sort, after, limit: 2 });
		seen.push(...entries.map((entry) => entry.title));
		if (entries.length < 2) break;
		after = decodeCursor(encodeCursor(cursorAfter(entries.at(-1)!, sort)));
	}
	return seen;
}

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	seed([
		{ signal: 0.2, facts: 0.9, hype: 0.1 },
		{ signal: 0.9, facts: 0.3, hype: 0.6 },
		{ signal: null, facts: null, hype: null },
		{ signal: 0.5, facts: 0.5, hype: 0 },
		{ signal: 0.9, facts: 0.1, hype: 0.9 }
	]);
});

describe('stream scores', () => {
	it('carries Signal, Facts and Hype on every entry', () => {
		expect(stream(db, alice)[0]).toMatchObject({ signal: 0.9, facts: 0.1, hype: 0.9 });
		expect(stream(db, alice)[2]).toMatchObject({ signal: null, facts: null, hype: null });
	});

	it('sorts by a score, best first, unscored last, newest first among equals', () => {
		expect(titles({ sort: 'signal' })).toEqual(['Item 5', 'Item 2', 'Item 4', 'Item 1', 'Item 3']);
		expect(titles({ sort: 'facts' })).toEqual(['Item 1', 'Item 4', 'Item 2', 'Item 5', 'Item 3']);
		// Least hype first.
		expect(titles({ sort: 'hype' })).toEqual(['Item 4', 'Item 1', 'Item 2', 'Item 5', 'Item 3']);
	});

	it('pages a sorted stream with cursors, without gaps or repeats', () => {
		for (const sort of ['signal', 'facts', 'hype'] as const)
			expect(pages(sort)).toEqual(titles({ sort }));
		expect(pages('newest')).toEqual(titles());
	});

	it('pages a score sort also with the unread filter and ties on the key', () => {
		seed(
			[0, 1, 2].map(() => ({ signal: 0.9, facts: 0.5, hype: 0.5 })),
			'b'
		);
		expect(stream(db, alice, { sort: 'signal' }).filter((e) => e.signal === 0.9)).toHaveLength(5);
		expect(pages('signal', { unreadOnly: true })).toEqual(
			titles({ sort: 'signal', unreadOnly: true })
		);
	});

	it('rejects a cursor of another order', () => {
		const [entry] = stream(db, alice, { limit: 1 });
		expect(() => stream(db, alice, { sort: 'signal', after: cursorAfter(entry!) })).toThrow(
			/another order/
		);
		expect(() => stream(db, alice, { after: cursorAfter(entry!, 'hype') })).toThrow(
			/another order/
		);
	});

	it('encodes a score cursor and refuses malformed ones', () => {
		const cursor = { publishedAt: new Date(1000), itemId: 'abc', score: -900 };
		expect(encodeCursor(cursor)).toBe('-900:1000_abc');
		expect(decodeCursor('-900:1000_abc')).toEqual(cursor);
		expect(decodeCursor('1000_abc')).toEqual({ publishedAt: new Date(1000), itemId: 'abc' });
		expect(decodeCursor('x:1000_abc')).toBeUndefined();
		expect(decodeCursor('1.5:1000_abc')).toBeUndefined();
	});

	it('filters by score bounds, leaving out unscored items', () => {
		expect(titles({ scores: { minSignal: 0.5 } })).toEqual(['Item 5', 'Item 4', 'Item 2']);
		expect(titles({ scores: { minFacts: 0.5 } })).toEqual(['Item 4', 'Item 1']);
		expect(titles({ scores: { maxHype: 0.5 } })).toEqual(['Item 4', 'Item 1']);
		expect(titles({ scores: { minSignal: 0.5, maxHype: 0.5 } })).toEqual(['Item 4']);
		expect(titles({ scores: {} })).toHaveLength(5);
	});

	it('applies score bounds to the unread count, the new-items count and mark all as read', () => {
		const scores = { minSignal: 0.5 };
		expect(unreadCount(db, alice)).toBe(5);
		expect(unreadCount(db, alice, { scores })).toBe(3);
		expect(arrivedSince(db, alice, new Date(0), { scores })).toBe(3);

		// No upTo: every unread item the filtered stream shows (a sorted stream has no newest).
		expect(markAllRead(db, alice, undefined, { scores })).toBe(3);
		expect(titles({ unreadOnly: true })).toEqual(['Item 3', 'Item 1']);
	});
});
