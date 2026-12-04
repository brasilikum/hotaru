// Only admins may use the instance's OpenRouter key (SI-578). A user without a key of their own
// must cause no call on it, through any path: the client, the pipeline's stages (alone or in an
// item stage shared with others), and the services built on the client. docs/costs.md
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { aiCalls, itemPipelineSteps } from '../db/schema.ts';
import { Pipeline } from '../pipeline/pipeline.ts';
import type { PipelineStage } from '../pipeline/stage.ts';
import { ensurePipelineEnabledSince } from '../pipeline/store.ts';
import { addItems } from '../services/items.ts';
import {
	aiAccess,
	canUseAi,
	deleteModelKey,
	NO_MODEL_KEY_MESSAGE,
	NoModelKeyError
} from '../services/model-keys.ts';
import { subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { INSTANCE_KEY, recordingOpenRouter, storeModelKey } from '../services/test-openrouter.ts';
import { setAiBudget } from './ledger.ts';
import { BudgetExceededError } from './openrouter.ts';

const NOW = new Date('2026-11-27T12:00:00Z');
const CAROL_KEY = 'sk-or-v1-carol-own-key-00000000000000cccc';

let db: Db;
/** An admin: may use the instance's key. */
let admin: string;
/** A user without a key of their own: no AI. */
let reader: string;
/** A user with a key of their own. */
let carol: string;
let pipeline: Pipeline | undefined;

beforeEach(() => {
	({ db } = testDb());
	admin = createUser(db, 'admin', 'admin');
	reader = createUser(db, 'reader');
	carol = createUser(db, 'carol');
	storeModelKey(db, carol, CAROL_KEY);
});

afterEach(async () => {
	await pipeline?.close();
	pipeline = undefined;
});

const ledger = () =>
	db
		.select({ userId: aiCalls.userId, ownKey: aiCalls.ownKey })
		.from(aiCalls)
		.all()
		.sort((a, b) => a.userId.localeCompare(b.userId));

describe('who may use which key', () => {
	it('gives admins the instance’s key, own keys to their owners, and nobody else any', () => {
		expect(aiAccess(db, admin)).toBe('instance');
		expect(aiAccess(db, carol)).toBe('own');
		expect(aiAccess(db, reader)).toBe('none');
		// An unknown user is no admin.
		expect(aiAccess(db, 'nobody')).toBe('none');
		expect([admin, carol, reader].map((id) => canUseAi(db, id))).toEqual([true, true, false]);
		// An admin with a key of their own pays with it.
		storeModelKey(db, admin, 'sk-or-v1-admin-own-key-000000000000000aaa');
		expect(aiAccess(db, admin)).toBe('own');
	});
});

describe('the OpenRouter client', () => {
	it('makes no call for a user without a key, and records nothing', async () => {
		const { ai, keys } = recordingOpenRouter(db);
		await expect(
			ai.chat({ messages: [] }, { userIds: [reader], stage: 'summarize' })
		).rejects.toBeInstanceOf(NoModelKeyError);
		await expect(
			ai.decide({ model: 'jev', state: {}, questions: {} }, { userIds: [reader], stage: 'gate' })
		).rejects.toThrow(NO_MODEL_KEY_MESSAGE);
		expect(keys).toEqual([]);
		expect(ledger()).toEqual([]);
	});

	it('still calls for admins on the instance’s key, and for users with their own', async () => {
		const { ai, keys } = recordingOpenRouter(db);
		await ai.chat({ messages: [] }, { userIds: [admin], stage: 'summarize' });
		await ai.chat({ messages: [] }, { userIds: [carol], stage: 'summarize' });
		expect(keys).toEqual([INSTANCE_KEY, CAROL_KEY]);
		expect(ledger()).toEqual(
			[
				{ userId: admin, ownKey: false },
				{ userId: carol, ownKey: true }
			].sort((a, b) => a.userId.localeCompare(b.userId))
		);
	});

	it('leaves a user without a key out of a shared call: the others pay it alone', async () => {
		const { ai, keys } = recordingOpenRouter(db);
		await ai.chat({ messages: [] }, { userIds: [reader, admin], stage: 'dedupe' });
		await ai.chat({ messages: [] }, { userIds: [reader, carol], stage: 'dedupe' });
		expect(keys).toEqual([INSTANCE_KEY, CAROL_KEY]);
		expect(ledger().map((row) => row.userId)).not.toContain(reader);
	});

	it('says over budget, not “no key”, when the only allowed payer is over budget', async () => {
		setAiBudget(db, admin, 0);
		const { ai, keys } = recordingOpenRouter(db);
		await expect(
			ai.chat({ messages: [] }, { userIds: [admin], stage: 's' })
		).rejects.toBeInstanceOf(BudgetExceededError);
		await expect(
			ai.chat({ messages: [] }, { userIds: [admin, reader], stage: 's' })
		).rejects.toBeInstanceOf(NoModelKeyError);
		expect(keys).toEqual([]);
	});

	it('works for a user as soon as they set a key, and stops once they remove it', async () => {
		const { ai, keys } = recordingOpenRouter(db);
		const call = () => ai.chat({ messages: [] }, { userIds: [reader], stage: 's' });
		await expect(call()).rejects.toBeInstanceOf(NoModelKeyError);
		storeModelKey(db, reader, 'sk-or-v1-reader-own-key-0000000000000rrrr');
		await call();
		expect(keys).toEqual(['sk-or-v1-reader-own-key-0000000000000rrrr']);
		deleteModelKey(db, reader);
		await expect(call()).rejects.toBeInstanceOf(NoModelKeyError);
		expect(keys).toHaveLength(1);
	});
});

describe('the pipeline', () => {
	/** A paid stage that makes one call per unit through `context.ai`. */
	const stage = (scope: 'item' | 'user'): PipelineStage => ({
		name: `paid-${scope}`,
		label: `Paid ${scope}`,
		scope,
		paid: true,
		defaultEnabled: true,
		run: async (context, units) => {
			const outcomes = [];
			for (const unit of units) {
				await context.once(unit, 'call', () => context.ai.chat(unit, { messages: [] }));
				outcomes.push({ status: 'done' as const });
			}
			return outcomes;
		}
	});

	/** One item in a feed that `followers` follow. */
	function feed(followers: string[]) {
		ensurePipelineEnabledSince(db, new Date(0));
		const url = 'https://example.test/feed';
		const { source } = subscribe(db, followers[0]!, { type: 'rss', url });
		for (const userId of followers.slice(1)) subscribe(db, userId, { type: 'rss', url });
		addItems(db, source.id, [
			{ guid: 'one', url: 'https://example.test/one', title: 'One', publishedAt: NOW }
		]);
	}

	async function run(followers: string[]) {
		feed(followers);
		const recording = recordingOpenRouter(db, { now: () => NOW });
		pipeline = await Pipeline.open(db, {
			stages: [stage('item'), stage('user')],
			ai: recording.ai,
			now: () => NOW,
			log: () => {}
		});
		await pipeline.idle();
		const steps = db
			.select({
				userId: itemPipelineSteps.userId,
				stage: itemPipelineSteps.stage,
				status: itemPipelineSteps.status,
				reason: itemPipelineSteps.reason
			})
			.from(itemPipelineSteps)
			.all();
		return { keys: recording.keys, steps };
	}

	it('skips every paid stage for a user without a key, and calls nothing', async () => {
		const { keys, steps } = await run([reader]);
		expect(keys).toEqual([]);
		expect(steps).toHaveLength(2);
		for (const step of steps) expect(step).toMatchObject({ status: 'skipped', reason: 'no_key' });
		expect(ledger()).toEqual([]);
	});

	it('runs a shared item for the admin alone: one call, paid by the admin', async () => {
		const { keys, steps } = await run([admin, reader]);
		// The item stage once, the user stage once: both for the admin, on the instance's key.
		expect(keys).toEqual([INSTANCE_KEY, INSTANCE_KEY]);
		expect(ledger().every((row) => row.userId === admin)).toBe(true);
		expect(steps.filter((s) => s.userId === reader)).toEqual([
			{ userId: reader, stage: 'paid-item', status: 'skipped', reason: 'no_key' },
			{ userId: reader, stage: 'paid-user', status: 'skipped', reason: 'no_key' }
		]);
		expect(steps.filter((s) => s.userId === admin).every((s) => s.status === 'done')).toBe(true);
	});

	it('runs a shared item for a user with their own key on that key, never the instance’s', async () => {
		const { keys, steps } = await run([carol, reader]);
		expect(keys).toEqual([CAROL_KEY, CAROL_KEY]);
		expect(ledger().every((row) => row.userId === carol && row.ownKey)).toBe(true);
		expect(steps.filter((s) => s.userId === reader).every((s) => s.reason === 'no_key')).toBe(true);
	});
	it('skips only the units whose users lost the right mid-stage when it ends the stage', async () => {
		feed([admin, carol]);
		const recording = recordingOpenRouter(db, { now: () => NOW });
		pipeline = await Pipeline.open(db, {
			stages: [
				{
					...stage('item'),
					// Carol removes her key while the stage runs; her unit's call ends the stage.
					run: async (context, units) => {
						deleteModelKey(db, carol);
						for (const unit of [...units].reverse()) await context.ai.chat(unit, { messages: [] });
						return units.map(() => ({ status: 'done' as const }));
					}
				}
			],
			ai: recording.ai,
			now: () => NOW,
			log: () => {}
		});
		await pipeline.idle();
		const steps = db
			.select({
				userId: itemPipelineSteps.userId,
				status: itemPipelineSteps.status,
				reason: itemPipelineSteps.reason
			})
			.from(itemPipelineSteps)
			.all();
		expect(recording.keys).toEqual([]);
		expect(steps).toContainEqual({ userId: carol, status: 'skipped', reason: 'no_key' });
		// The admin's unit fails, so it runs again, instead of being skipped for good.
		expect(steps.find((step) => step.userId === admin)?.status).toBe('failed');
	});
});
