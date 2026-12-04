import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { aiCalls, itemPipelineSteps, items, userSettings } from '../db/schema.ts';
import { Pipeline } from '../pipeline/pipeline.ts';
import type { PipelineStage, StageOutcome } from '../pipeline/stage.ts';
import { ensurePipelineEnabledSince } from '../pipeline/store.ts';
import { addItems } from '../services/items.ts';
import { subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { startOfDay, startOfMonth, startOfNextMonth } from './calendar.ts';
import {
	aiBudget,
	budgetStatus,
	costOverview,
	DEFAULT_MONTHLY_BUDGET_USD,
	estimateCost,
	recordAiCall,
	setAiBudget,
	withinBudget
} from './ledger.ts';
import {
	BudgetExceededError,
	OpenRouter,
	OpenRouterError,
	openRouterKeyUsage
} from './openrouter.ts';

let db: Db;
let alice: string;
let bob: string;
let pipeline: Pipeline | undefined;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice', 'admin');
	bob = createUser(db, 'bob', 'admin');
});

afterEach(async () => {
	await pipeline?.close();
	pipeline = undefined;
});

const NOW = new Date('2026-11-14T12:00:00Z');

function call(overrides: Partial<Parameters<typeof recordAiCall>[1]> = {}) {
	recordAiCall(db, {
		callId: crypto.randomUUID(),
		userIds: [alice],
		stage: 'summarize',
		kind: 'model',
		model: 'openai/gpt-6-luna',
		tokensIn: 500,
		tokensOut: 60,
		costUsd: 0.001,
		at: NOW,
		...overrides
	});
}

function setTimeZone(userId: string, timeZone: string) {
	db.insert(userSettings)
		.values({ userId, timeZone })
		.onConflictDoUpdate({ target: userSettings.userId, set: { timeZone } })
		.run();
}

/** A fake OpenRouter: answers every call with `cost`, and counts the calls. */
function fakeOpenRouter(cost = 0.001) {
	const requests: { url: string; body: Record<string, unknown> }[] = [];
	const fetch: typeof globalThis.fetch = (async (url: string, init: RequestInit) => {
		const body = JSON.parse(String(init.body)) as Record<string, unknown>;
		requests.push({ url, body });
		const usage = url.endsWith('/decisions')
			? { input_tokens: 1300, output_tokens: 0, cost }
			: { prompt_tokens: 480, completion_tokens: 60, cost };
		return Response.json({
			id: `gen-${requests.length}`,
			// The fallback answered.
			model: (body.models as string[] | undefined)?.[1] ?? body.model,
			choices: [{ message: { content: 'A summary.' } }],
			answers: { worth: 0.8 },
			usage
		});
	}) as typeof fetch;
	return { fetch, requests };
}

describe('the cost ledger', () => {
	it('splits a call between the users who pay for it, once per generation ID', () => {
		call({ callId: 'gen-1', userIds: [alice, bob], tokensIn: 501, tokensOut: 61, costUsd: 0.003 });
		call({ callId: 'gen-1', userIds: [alice, bob], tokensIn: 501, tokensOut: 61, costUsd: 0.003 });
		const rows = db.select().from(aiCalls).all();
		expect(rows).toHaveLength(2);
		expect(rows.map((row) => row.costUsd)).toEqual([0.0015, 0.0015]);
		expect(rows.reduce((sum, row) => sum + row.tokensIn, 0)).toBe(501);
		expect(rows.reduce((sum, row) => sum + row.tokensOut, 0)).toBe(61);
	});

	it('has a default budget, and refuses a negative or huge one', () => {
		expect(aiBudget(db, alice)).toBe(DEFAULT_MONTHLY_BUDGET_USD);
		expect(setAiBudget(db, alice, 2.499)).toBe(2.5);
		expect(aiBudget(db, alice)).toBe(2.5);
		expect(() => setAiBudget(db, alice, -1)).toThrow(RangeError);
		expect(() => setAiBudget(db, alice, 1e6)).toThrow(RangeError);
		expect(() => setAiBudget(db, alice, Number.NaN)).toThrow(RangeError);
		expect(aiBudget(db, bob)).toBe(DEFAULT_MONTHLY_BUDGET_USD);
	});

	it('keeps other preferences when the budget is set', () => {
		db.insert(userSettings)
			.values({ userId: alice, preferences: { markReadOn: 'scroll' } })
			.run();
		setAiBudget(db, alice, 3);
		const row = db.select().from(userSettings).where(eq(userSettings.userId, alice)).get();
		expect(row?.preferences).toEqual({ markReadOn: 'scroll', aiBudgetUsd: 3 });
	});

	it('counts the month in the user’s time zone', () => {
		setTimeZone(alice, 'Europe/Berlin');
		// 23:30 UTC on Oct 31 is already Nov 1 in Berlin.
		call({ at: new Date('2026-10-31T23:30:00Z'), costUsd: 1 });
		call({ at: new Date('2026-10-31T22:30:00Z'), costUsd: 5 });
		expect(budgetStatus(db, alice, NOW).spentUsd).toBe(1);
		expect(startOfMonth(NOW, 'Europe/Berlin').toISOString()).toBe('2026-10-31T23:00:00.000Z');
		expect(startOfNextMonth(NOW, 'Europe/Berlin').toISOString()).toBe('2026-11-30T23:00:00.000Z');
		// Summer time: Berlin is UTC+2 on Oct 1.
		expect(startOfMonth(new Date('2026-10-15T12:00:00Z'), 'Europe/Berlin').toISOString()).toBe(
			'2026-09-30T22:00:00.000Z'
		);
		expect(startOfNextMonth(new Date('2026-12-15T12:00:00Z'), 'UTC').toISOString()).toBe(
			'2027-01-01T00:00:00.000Z'
		);
		// Asunción's clocks skipped from 00:00 to 01:00 on Oct 1, 2023: October starts at 01:00.
		expect(
			startOfNextMonth(new Date('2023-09-15T12:00:00Z'), 'America/Asuncion').toISOString()
		).toBe('2023-10-01T04:00:00.000Z');
		expect(startOfDay(new Date('2018-08-12T12:00:00Z'), 'America/Santiago').toISOString()).toBe(
			'2018-08-12T04:00:00.000Z'
		);
	});

	it('is reached when the month’s spend meets the budget', () => {
		setAiBudget(db, alice, 2);
		call({ costUsd: 1 });
		expect(withinBudget(db, alice, NOW)).toBe(true);
		call({ costUsd: 1 });
		expect(budgetStatus(db, alice, NOW)).toMatchObject({ reached: true, remainingUsd: 0 });
		// A budget of 0 allows no paid calls at all.
		setAiBudget(db, bob, 0);
		expect(withinBudget(db, bob, NOW)).toBe(false);
	});

	it('sums today, the month, stages and models, and forecasts the month', () => {
		call({ itemId: null, stage: 'summarize', costUsd: 0.02, at: new Date('2026-11-14T08:00:00Z') });
		call({ stage: 'summarize', costUsd: 0.01, at: new Date('2026-11-13T08:00:00Z') });
		call({
			stage: 'triage',
			kind: 'jev',
			model: 'typesafe/jev-1.14',
			costUsd: 0.005,
			at: new Date('2026-11-12T08:00:00Z')
		});
		// Last month: not part of this month.
		call({ costUsd: 9, at: new Date('2026-10-20T08:00:00Z') });
		// Bob's: never Alice's.
		call({ userIds: [bob], costUsd: 7 });

		const overview = costOverview(db, alice, NOW);
		expect(overview.todayUsd).toBeCloseTo(0.02);
		expect(overview.spentUsd).toBeCloseTo(0.035);
		expect(overview.byStage.map((s) => [s.stage, s.calls])).toEqual([
			['summarize', 2],
			['triage', 1]
		]);
		expect(overview.byModel.map((m) => [m.model, m.kind])).toEqual([
			['openai/gpt-6-luna', 'model'],
			['typesafe/jev-1.14', 'jev']
		]);
		// The last 7 days spent 0.035; 16.5 days are left in November.
		expect(overview.forecastUsd).toBeCloseTo(0.035 + (0.035 / 7) * 16.5);
	});

	it('estimates a run from what each stage cost per item', () => {
		const [one, two] = ['item-1', 'item-2'].map((guid) => itemFor(guid));
		call({ itemId: one, stage: 'summarize', costUsd: 0.002 });
		call({ itemId: two, stage: 'summarize', costUsd: 0.004 });
		call({ itemId: one, stage: 'triage', costUsd: 0.0001 });
		// Older than 30 days: not part of the estimate.
		call({ itemId: two, stage: 'triage', costUsd: 1, at: new Date('2026-09-01T00:00:00Z') });

		const estimate = estimateCost(db, alice, {
			items: 30,
			stages: ['triage', 'summarize', 'score'],
			now: NOW
		});
		expect(estimate.perItemUsd).toBeCloseTo(0.003 + 0.0001);
		expect(estimate.costUsd).toBeCloseTo(30 * 0.0031);
		expect(estimate.unknownStages).toEqual(['score']);
	});
});

/** An item in Alice's stream. */
function itemFor(guid: string): string {
	const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
	addItems(db, source.id, [
		{ guid, url: `https://example.test/${guid}`, title: guid, publishedAt: NOW }
	]);
	return db.select({ id: items.id }).from(items).where(eq(items.guid, guid)).get()?.id as string;
}

describe('the OpenRouter client', () => {
	it('records each call with the model that answered and OpenRouter’s cost', async () => {
		const fake = fakeOpenRouter(0.00009);
		const client = new OpenRouter({ db, apiKey: 'test', fetch: fake.fetch, now: () => NOW });
		const result = await client.chat(
			{ models: ['openai/gpt-6-luna', 'deepseek/deepseek-v4.1-flash'], messages: [] },
			{ userIds: [alice], stage: 'summarize' }
		);
		expect(result).toEqual({
			id: 'gen-1',
			model: 'deepseek/deepseek-v4.1-flash',
			content: 'A summary.',
			usage: { tokensIn: 480, tokensOut: 60, costUsd: 0.00009 }
		});
		const decision = await client.decide(
			{ model: '~typesafe/jev-latest', state: {}, questions: {} },
			{ userIds: [alice], stage: 'triage' }
		);
		expect(decision.answers).toEqual({ worth: 0.8 });
		expect(fake.requests[1]?.url).toBe('https://openrouter.ai/api/alpha/decisions');
		expect(
			db
				.select({ callId: aiCalls.callId, kind: aiCalls.kind, model: aiCalls.model })
				.from(aiCalls)
				.all()
		).toEqual([
			{ callId: 'gen-1', kind: 'model', model: 'deepseek/deepseek-v4.1-flash' },
			{ callId: 'gen-2', kind: 'jev', model: '~typesafe/jev-latest' }
		]);
	});

	it('makes no call once every user it is for is over budget', async () => {
		const fake = fakeOpenRouter(1);
		const client = new OpenRouter({ db, apiKey: 'test', fetch: fake.fetch, now: () => NOW });
		setAiBudget(db, alice, 2);
		setAiBudget(db, bob, 0);
		const chat = () => client.chat({ messages: [] }, { userIds: [alice], stage: 's' });
		await chat();
		await chat();
		await expect(chat()).rejects.toBeInstanceOf(BudgetExceededError);
		expect(fake.requests).toHaveLength(2);
	});

	it('charges only the users still within budget', async () => {
		const fake = fakeOpenRouter(0.004);
		const client = new OpenRouter({ db, apiKey: 'test', fetch: fake.fetch, now: () => NOW });
		setAiBudget(db, bob, 0);
		await client.chat({ messages: [] }, { userIds: [alice, bob], stage: 's' });
		expect(
			db.select({ userId: aiCalls.userId, cost: aiCalls.costUsd }).from(aiCalls).all()
		).toEqual([{ userId: alice, cost: 0.004 }]);
	});

	it('records nothing for a failed call', async () => {
		const client = new OpenRouter({
			db,
			apiKey: 'test',
			fetch: (async () =>
				Response.json(
					{ error: { message: 'Key limit exceeded' } },
					{ status: 402 }
				)) as typeof fetch
		});
		await expect(
			client.chat({ messages: [] }, { userIds: [alice], stage: 's' })
		).rejects.toMatchObject({ status: 402, message: 'Key limit exceeded' });
		await expect(
			new OpenRouter({ db, apiKey: '' }).chat({ messages: [] }, { userIds: [alice], stage: 's' })
		).rejects.toThrow('OPENROUTER_API_KEY');
		expect(db.select().from(aiCalls).all()).toEqual([]);
	});

	it('fails a call whose answer can’t be read, and starts none once the stage stops', async () => {
		const unreadable = new OpenRouter({
			db,
			apiKey: 'test',
			fetch: (async () => new Response('<html>Bad gateway</html>')) as typeof fetch
		});
		await expect(
			unreadable.chat({ messages: [] }, { userIds: [alice], stage: 's' })
		).rejects.toBeInstanceOf(OpenRouterError);

		const fake = fakeOpenRouter();
		const client = new OpenRouter({ db, apiKey: 'test', fetch: fake.fetch });
		const stopped = new AbortController();
		stopped.abort();
		await expect(
			client.chat({ messages: [] }, { userIds: [alice], stage: 's', signal: stopped.signal })
		).rejects.toThrow();
		expect(fake.requests).toHaveLength(0);
		expect(db.select().from(aiCalls).all()).toEqual([]);
	});

	it('reads the key’s usage', async () => {
		const usage = await openRouterKeyUsage({
			apiKey: 'test',
			fetch: (async () =>
				Response.json({
					data: { usage: 3, usage_daily: 0.1, usage_weekly: 0.5, usage_monthly: 1.2, limit: 10 }
				})) as typeof fetch
		});
		expect(usage).toMatchObject({ monthlyUsd: 1.2, limitUsd: 10, limitRemainingUsd: null });
		await expect(
			openRouterKeyUsage({
				apiKey: 'test',
				fetch: (async () => new Response('', { status: 401 })) as typeof fetch
			})
		).rejects.toBeInstanceOf(OpenRouterError);
	});
});

describe('the budget in the pipeline', () => {
	/** A paid stage that summarizes each unit, one after another, through `context.ai`. */
	function summarize(): PipelineStage {
		return {
			name: 'summarize',
			label: 'Summarize',
			scope: 'user',
			paid: true,
			defaultEnabled: true,
			run: async (context, units) => {
				const outcomes: StageOutcome[] = [];
				for (const unit of units) {
					try {
						const result = await context.once(unit, 'summary', () =>
							context.ai.chat(unit, { model: 'openai/gpt-6-luna', messages: [] })
						);
						outcomes.push({ status: 'done', note: result.content });
					} catch (error) {
						if (error instanceof BudgetExceededError)
							outcomes.push({ status: 'skipped', reason: 'budget' });
						else throw error;
					}
				}
				return outcomes;
			}
		};
	}

	function feed(n: number) {
		// The pipeline queues items that arrived after it was turned on.
		ensurePipelineEnabledSince(db, new Date(0));
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		addItems(
			db,
			source.id,
			Array.from({ length: n }, (_, i) => ({
				guid: `item-${i + 1}`,
				url: `https://example.test/${i + 1}`,
				title: `Item ${i + 1}`,
				publishedAt: NOW
			}))
		);
	}

	const steps = () =>
		db
			.select({ status: itemPipelineSteps.status, reason: itemPipelineSteps.reason })
			.from(itemPipelineSteps)
			.all();

	it('stops calling at the cap, and skips the rest for the budget', async () => {
		const fake = fakeOpenRouter(1);
		setAiBudget(db, alice, 3);
		feed(5);
		pipeline = await Pipeline.open(db, {
			stages: [summarize()],
			ai: new OpenRouter({ db, apiKey: 'test', fetch: fake.fetch, now: () => NOW }),
			now: () => NOW,
			log: () => {}
		});
		await pipeline.idle();

		expect(fake.requests).toHaveLength(3);
		expect(budgetStatus(db, alice, NOW)).toMatchObject({ reached: true });
		const outcomes = steps();
		expect(outcomes.filter((s) => s.status === 'done')).toHaveLength(3);
		expect(outcomes.filter((s) => s.reason === 'budget')).toHaveLength(2);
	});

	it('skips only the units of users over budget when a refusal ends the stage', async () => {
		ensurePipelineEnabledSince(db, new Date(0));
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		subscribe(db, bob, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, source.id, [
			{ guid: 'one', url: 'https://example.test/one', title: 'One', publishedAt: NOW }
		]);
		setAiBudget(db, alice, 0);
		const fake = fakeOpenRouter(1);
		pipeline = await Pipeline.open(db, {
			stages: [
				{
					...summarize(),
					// Lets the refusal for Alice end the whole stage.
					run: async (context, units) => {
						for (const unit of units) await context.ai.chat(unit, { messages: [] });
						return units.map(() => ({ status: 'done' }));
					}
				}
			],
			// Let Alice's unit into the stage, so the client refuses it there.
			allowPaid: () => true,
			ai: new OpenRouter({ db, apiKey: 'test', fetch: fake.fetch, now: () => NOW }),
			now: () => NOW,
			log: () => {}
		});
		await pipeline.idle();
		const byUser = db
			.select({
				userId: itemPipelineSteps.userId,
				status: itemPipelineSteps.status,
				reason: itemPipelineSteps.reason
			})
			.from(itemPipelineSteps)
			.all();
		expect(byUser).toContainEqual({ userId: alice, status: 'skipped', reason: 'budget' });
		expect(byUser.find((step) => step.userId === bob)?.status).not.toBe('skipped');
	});

	it('skips a paid stage for a user already over budget, without running it', async () => {
		const fake = fakeOpenRouter();
		setAiBudget(db, alice, 0);
		feed(2);
		pipeline = await Pipeline.open(db, {
			stages: [summarize()],
			ai: new OpenRouter({ db, apiKey: 'test', fetch: fake.fetch, now: () => NOW }),
			now: () => NOW,
			log: () => {}
		});
		await pipeline.idle();
		expect(fake.requests).toHaveLength(0);
		expect(steps()).toEqual([
			{ status: 'skipped', reason: 'budget' },
			{ status: 'skipped', reason: 'budget' }
		]);
	});

	it('skips a unit for the budget when the stage lets the refusal through', async () => {
		setAiBudget(db, alice, 1);
		feed(1);
		const fake = fakeOpenRouter(1);
		const ai = new OpenRouter({ db, apiKey: 'test', fetch: fake.fetch, now: () => NOW });
		pipeline = await Pipeline.open(db, {
			stages: [
				{
					...summarize(),
					// Spends the budget, then makes a second call that the client refuses.
					run: async (context, units) => {
						for (const unit of units) {
							await context.ai.chat(unit, { messages: [] });
							await context.ai.chat(unit, { messages: [] });
						}
						return units.map(() => ({ status: 'done' }));
					}
				}
			],
			ai,
			now: () => NOW,
			log: () => {}
		});
		await pipeline.idle();
		expect(fake.requests).toHaveLength(1);
		expect(steps()).toEqual([{ status: 'skipped', reason: 'budget' }]);
	});
});
