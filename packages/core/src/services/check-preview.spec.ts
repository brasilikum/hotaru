import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetExceededError, type AiClient, type DecisionRequest } from '../ai/openrouter.ts';
import type { Db } from '../db/client.ts';
import { aiCalls, items, userItems, users } from '../db/schema.ts';
import { CHECK_PREVIEW_DAILY_CAP, CHECK_PREVIEW_STAGE, previewCheck } from './check-preview.ts';
import { CheckError, listChecks } from './checks.ts';
import { addItems } from './items.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';
import { NoModelKeyError } from './model-keys.ts';
import { INSTANCE_KEY, recordingOpenRouter } from './test-openrouter.ts';

let db: Db;
let alice: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const TEXT = 'A long article about the election and what both parties promise. '.repeat(3);

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
});

/** n items, newest last; the first `filtered` are filtered by the gate. */
function seed(n: number, { filtered = 0, short = 0 } = {}) {
	const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/a' });
	addItems(
		db,
		source.id,
		Array.from({ length: n }, (_, i) => ({
			guid: `a${i}`,
			title: `Item ${i + 1}`,
			publishedAt: new Date(Date.UTC(2026, 10, 1, i))
		}))
	);
	return Array.from({ length: n }, (_, i) => {
		const id = db
			.select({ id: items.id })
			.from(items)
			.where(eq(items.guid, `a${i}`))
			.get()!.id;
		db.update(items)
			.set({ text: i < short ? 'Short.' : TEXT })
			.where(eq(items.id, id))
			.run();
		db.update(userItems)
			.set({ gate: i < filtered ? 'filtered' : 'passed' })
			.where(and(eq(userItems.userId, alice), eq(userItems.itemId, id)))
			.run();
		return id;
	});
}

const draft = {
	name: 'Politics',
	icon: 'scale',
	type: 'scale' as const,
	question: 'Left or right?',
	low: 'Left',
	high: 'Right',
	levels: 3
};

function fakeAi(decide: AiClient['decide']): AiClient {
	return { chat: () => Promise.reject(new Error('no chat')), decide };
}

const answer = (score: number) => ({
	id: crypto.randomUUID(),
	model: 'typesafe/jev-1.14',
	answers: {
		check_1_applies: { type: 'noul', noul: 0.9 },
		check_1: { type: 'score', score }
	},
	usage: { tokensIn: 900, tokensOut: 0, costUsd: 0.00004 }
});

describe('check preview', () => {
	it('asks only the draft’s questions about the newest items with text, and saves nothing', async () => {
		const ids = seed(14, { filtered: 1, short: 2 });
		const decide = vi.fn((request: DecisionRequest) => {
			void request;
			return Promise.resolve(answer(2));
		});
		const preview = await previewCheck(db, fakeAi(decide), alice, draft, () => NOW);
		expect(decide).toHaveBeenCalledTimes(10);
		expect(Object.keys(decide.mock.calls[0]![0].questions)).toEqual(['check_1_applies', 'check_1']);
		expect(decide.mock.calls[0]![0].state).toMatchObject({ excerpt: TEXT.trim() });
		// Newest first, ten of them: items 14 down to 5.
		expect(preview.items.map((i) => i.itemId)).toEqual(ids.slice(4).reverse());
		expect(preview.items[0]!.answer).toEqual({
			checkId: 'preview',
			applies: 0.9,
			value: 1,
			choice: null
		});
		expect(preview.costUsd).toBeCloseTo(0.0004);
		expect(listChecks(db, alice)).toEqual([]);
	});

	it('refuses a draft it can’t ask, before calling anything', async () => {
		seed(2);
		const decide = vi.fn();
		await expect(
			previewCheck(db, fakeAi(decide), alice, { ...draft, high: '' }, () => NOW)
		).rejects.toThrow(CheckError);
		expect(decide).not.toHaveBeenCalled();
	});

	it('stops after the daily cap', async () => {
		const [id] = seed(1);
		db.insert(aiCalls)
			.values(
				Array.from({ length: CHECK_PREVIEW_DAILY_CAP * 10 }, (_, i) => ({
					callId: `c${i}`,
					userId: alice,
					stage: CHECK_PREVIEW_STAGE,
					itemId: id,
					kind: 'jev' as const,
					model: 'jev',
					tokensIn: 1,
					tokensOut: 0,
					costUsd: 0,
					createdAt: NOW
				}))
			)
			.run();
		await expect(
			previewCheck(
				db,
				fakeAi(() => Promise.resolve(answer(1))),
				alice,
				draft,
				() => NOW
			)
		).rejects.toMatchObject({ kind: 'too_many' });
	});

	it('passes on the budget error', async () => {
		seed(2);
		await expect(
			previewCheck(
				db,
				fakeAi(() => Promise.reject(new BudgetExceededError())),
				alice,
				draft,
				() => NOW
			)
		).rejects.toThrow(BudgetExceededError);
	});
});

describe('check costs', () => {
	it('estimates each check from its question tokens, the gate’s price per token and pace', async () => {
		const { createCheck } = await import('./checks.ts');
		const { checkCosts } = await import('./check-preview.ts');
		const ids = seed(3);
		// 3 items judged over the last 3 days, at $1 per million tokens.
		ids.forEach((itemId, i) =>
			db
				.insert(aiCalls)
				.values({
					callId: `g${i}`,
					userId: alice,
					stage: 'gate',
					itemId,
					kind: 'jev',
					model: 'jev',
					tokensIn: 1_000_000,
					tokensOut: 0,
					costUsd: 1,
					createdAt: new Date(NOW.getTime() - (3 - i) * 86_400_000)
				})
				.run()
		);
		const check = createCheck(db, alice, draft);
		const off = createCheck(db, alice, { ...draft, name: 'Off', enabled: false });
		const costs = checkCosts(db, alice, NOW);
		expect(costs.itemsPerDay).toBeCloseTo(1);
		expect(costs.usdPerToken).toBeCloseTo(1e-6);
		const [mine, other] = costs.checks;
		expect(mine!.checkId).toBe(check.id);
		expect(mine!.tokensPerItem).toBeGreaterThan(50);
		expect(mine!.usdPerMonth).toBeCloseTo(mine!.tokensPerItem * 1e-6 * 30);
		expect(other).toMatchObject({ checkId: off.id, usdPerMonth: 0 });
	});
});

describe('a preview without the right to use AI (SI-578)', () => {
	it('calls nothing for a reader without a key; an admin’s goes out on the instance’s key', async () => {
		seed(2);
		const { ai, keys } = recordingOpenRouter(db, { answers: answer(2).answers });
		await expect(previewCheck(db, ai, alice, draft, () => NOW)).rejects.toBeInstanceOf(
			NoModelKeyError
		);
		expect(keys).toEqual([]);
		db.update(users).set({ role: 'admin' }).where(eq(users.id, alice)).run();
		const preview = await previewCheck(db, ai, alice, draft, () => NOW);
		expect(preview.items).toHaveLength(2);
		expect(keys).toEqual([INSTANCE_KEY, INSTANCE_KEY]);
	});
});
