// The stream by the user's own checks (SI-567): answers on items, bounds, sorts. docs/checks.md
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items } from '../db/schema.ts';
import {
	checkFingerprint,
	createCheck,
	storeCheckAnswers,
	updateCheck,
	type Check
} from './checks.ts';
import {
	addItems,
	cursorAfter,
	decodeCursor,
	encodeCursor,
	markAllRead,
	stream,
	unreadCount,
	type CheckSort,
	type StreamOptions
} from './items.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let bob: string;
let politics: Check;
let camp: Check;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));

type Answer = { value: number; applies?: number | null; choice?: number | null } | null;

/** Items 1–n, item n the newest, with Alice's politics answers. Returns the item IDs. */
function seed(answers: Answer[]) {
	const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/a' });
	subscribe(db, bob, { type: 'rss', url: 'https://example.test/a' });
	addItems(
		db,
		source.id,
		answers.map((_, i) => ({
			guid: `a${i}`,
			title: `Item ${i + 1}`,
			publishedAt: new Date(Date.UTC(2026, 10, 1 + i))
		}))
	);
	return answers.map((answer, i) => {
		const id = db
			.select({ id: items.id })
			.from(items)
			.where(eq(items.guid, `a${i}`))
			.get()!.id;
		if (answer)
			storeCheckAnswers(
				db,
				alice,
				id,
				'jev',
				[
					{
						checkId: politics.id,
						asked: checkFingerprint(politics),
						applies: answer.applies === undefined ? 0.9 : answer.applies,
						value: answer.value,
						choice: null
					},
					{
						checkId: camp.id,
						asked: checkFingerprint(camp),
						applies: 0.9,
						value: 0.7,
						choice: answer.choice ?? 0
					}
				],
				NOW
			);
		return id;
	});
}

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	politics = createCheck(db, alice, {
		name: 'Politics',
		icon: 'scale',
		type: 'scale',
		question: 'Left or right?',
		low: 'Left',
		high: 'Right'
	});
	camp = createCheck(db, alice, {
		name: 'Camp',
		icon: 'users',
		type: 'choice',
		question: 'Which camp?',
		options: ['A', 'B']
	});
});

const titles = (options: StreamOptions = {}, userId = alice) =>
	stream(db, userId, options).map((item) => item.title);

describe('the stream by checks', () => {
	it('carries the answers of the checks that are turned on, in their order', () => {
		const [id] = seed([{ value: 0.25 }]);
		expect(stream(db, alice)[0]!.checks).toEqual([
			{ checkId: politics.id, applies: 0.9, value: 0.25, choice: null },
			{ checkId: camp.id, applies: 0.9, value: 0.7, choice: 0 }
		]);
		updateCheck(db, alice, politics.id, { position: 5 });
		expect(stream(db, alice)[0]!.checks.map((a) => a.checkId)).toEqual([camp.id, politics.id]);
		updateCheck(db, alice, camp.id, { enabled: false });
		expect(stream(db, alice)[0]!.checks.map((a) => a.checkId)).toEqual([politics.id]);
		// Bob has no checks: his items carry none, Alice's answers included.
		expect(stream(db, bob).find((i) => i.itemId === id)!.checks).toEqual([]);
	});

	it('keeps only items whose answer is in the bounds, where the check applies', () => {
		seed([{ value: 0 }, { value: 0.5 }, { value: 1 }, { value: 0.9, applies: 0.2 }, null]);
		expect(titles({ scores: { check: { checkId: politics.id, min: 0.5 } } })).toEqual([
			'Item 3',
			'Item 2'
		]);
		expect(titles({ scores: { check: { checkId: politics.id, max: 0.25 } } })).toEqual(['Item 1']);
		// Only the check named: no bound, every item.
		expect(titles({ scores: { check: { checkId: politics.id } } })).toHaveLength(5);
		// Another user can't filter by Alice's check: it matches none of their answers.
		expect(titles({ scores: { check: { checkId: politics.id, min: 0 } } }, bob)).toEqual([]);
	});

	it('filters a choice by its option', () => {
		seed([
			{ value: 0, choice: 0 },
			{ value: 0, choice: 1 },
			{ value: 0, choice: 1 }
		]);
		expect(titles({ scores: { check: { checkId: camp.id, choice: 1 } } })).toEqual([
			'Item 3',
			'Item 2'
		]);
	});

	it('applies the bounds to the unread count and “mark all as read”', () => {
		seed([{ value: 0.1 }, { value: 0.9 }, null]);
		const scores = { check: { checkId: politics.id, min: 0.5 } };
		expect(unreadCount(db, alice, { scores })).toBe(1);
		markAllRead(db, alice, undefined, { scores, now: NOW });
		expect(unreadCount(db, alice)).toBe(2);
	});

	it('sorts by a check, either way, with unanswered and non-applying items last, across pages', () => {
		seed([{ value: 0.5 }, { value: 1 }, null, { value: 0 }, { value: 0.9, applies: 0.1 }]);
		const all = (sort: CheckSort) => {
			const seen: string[] = [];
			let after: StreamOptions['after'];
			for (let page = 0; page < 10; page++) {
				const entries = stream(db, alice, {
					sort,
					scores: { check: { checkId: politics.id } },
					limit: 2,
					after
				});
				seen.push(...entries.map((e) => e.title));
				if (entries.length < 2) break;
				after = decodeCursor(encodeCursor(cursorAfter(entries.at(-1)!, sort)));
			}
			return seen;
		};
		expect(all('check_high')).toEqual(['Item 2', 'Item 1', 'Item 4', 'Item 5', 'Item 3']);
		expect(all('check_low')).toEqual(['Item 4', 'Item 1', 'Item 2', 'Item 5', 'Item 3']);
	});

	it('needs the check for a check sort', () => {
		expect(() => stream(db, alice, { sort: 'check_high' })).toThrow(/needs the check/);
	});
});
