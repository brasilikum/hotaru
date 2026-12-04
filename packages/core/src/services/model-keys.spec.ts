import { beforeEach, describe, expect, it } from 'vitest';
import { chatModels, ownKeyChatProvider, refusedKeyStatus } from '../agent/models.ts';
import { aiBudget, instanceSpentSince, setAiBudget } from '../ai/ledger.ts';
import { OpenRouter } from '../ai/openrouter.ts';
import { encryptSecret, secretKey } from '../crypto/secrets.ts';
import type { Db } from '../db/client.ts';
import { aiCalls, userModelKeys } from '../db/schema.ts';
import { unitsFor, memoName } from '../pipeline/task.ts';
import type { PipelineStage } from '../pipeline/stage.ts';
import { exportAccount } from './accounts.ts';
import {
	deleteModelKey,
	hasModelKey,
	ModelKeyError,
	modelKeyStatus,
	setModelKey,
	userModelKey
} from './model-keys.ts';
import { setDefaultQuotas } from './quotas.ts';
import { createUser, testDb } from './test-db.ts';

const ALICE_KEY = 'sk-or-v1-alice-own-key-0000000000000abcd';
const INSTANCE_KEY = 'sk-or-v1-instance-key-000000000000000000';

let db: Db;
let alice: string;
let bob: string;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob', 'admin');
});

/** OpenRouter's GET /api/v1/key: accepts only the keys it knows. */
function keyCheck(valid: string[]) {
	const asked: string[] = [];
	const fetch = (async (_url: string, init: RequestInit) => {
		const key = String(new Headers(init.headers).get('authorization')).replace('Bearer ', '');
		asked.push(key);
		if (!valid.includes(key)) return Response.json({ error: { message: 'No' } }, { status: 401 });
		return Response.json({ data: { usage: 0, limit: null } });
	}) as typeof globalThis.fetch;
	return { fetch, asked };
}

/** A chat completion endpoint that notes which key each call came with. */
function completions() {
	const keys: string[] = [];
	const fetch = (async (_url: string, init: RequestInit) => {
		keys.push(String(new Headers(init.headers).get('authorization')).replace('Bearer ', ''));
		return Response.json({
			id: `gen-${keys.length}`,
			model: 'openai/gpt-6-luna',
			choices: [{ message: { content: 'ok' } }],
			usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.002 }
		});
	}) as typeof globalThis.fetch;
	return { fetch, keys };
}

const storeKey = (userId: string, key: string) =>
	db
		.insert(userModelKeys)
		.values({ userId, credentials: encryptSecret(key), hint: key.slice(-4) })
		.run();

describe('a user’s own key', () => {
	it('is checked with OpenRouter, stored encrypted and shown only by its end', async () => {
		const check = keyCheck([ALICE_KEY]);
		const status = await setModelKey(db, alice, ` ${ALICE_KEY} `, { fetch: check.fetch });
		expect(check.asked).toEqual([ALICE_KEY]);
		expect(status).toMatchObject({ set: true, hint: 'abcd', error: null });
		expect(JSON.stringify(status)).not.toContain(ALICE_KEY);

		const [row] = db.select().from(userModelKeys).all();
		expect(row!.credentials).not.toContain(ALICE_KEY);
		expect(userModelKey(db, alice)).toBe(ALICE_KEY);
		expect(hasModelKey(db, bob)).toBe(false);
		expect(userModelKey(db, bob)).toBeNull();
	});

	it('is refused when OpenRouter doesn’t accept it, or when it isn’t a key', async () => {
		const check = keyCheck([]);
		await expect(setModelKey(db, alice, ALICE_KEY, { fetch: check.fetch })).rejects.toMatchObject({
			kind: 'rejected'
		});
		await expect(setModelKey(db, alice, 'short', { fetch: check.fetch })).rejects.toMatchObject({
			kind: 'invalid'
		});
		const down = (async () => {
			throw new Error(`fetch failed for ${ALICE_KEY}`);
		}) as typeof fetch;
		const error = await setModelKey(db, alice, ALICE_KEY, { fetch: down }).catch((e) => e);
		expect(error).toBeInstanceOf(ModelKeyError);
		expect(error.kind).toBe('unavailable');
		expect(error.message).not.toContain(ALICE_KEY);
		expect(modelKeyStatus(db, alice).set).toBe(false);
	});

	it('can be removed', async () => {
		storeKey(alice, ALICE_KEY);
		deleteModelKey(db, alice);
		expect(modelKeyStatus(db, alice)).toEqual({
			set: false,
			hint: null,
			updatedAt: null,
			error: null
		});
	});

	it('that can’t be read any more fails, rather than falling back to the instance’s key', () => {
		db.insert(userModelKeys)
			.values({
				userId: alice,
				credentials: encryptSecret(ALICE_KEY, secretKey('another server secret, long enough')),
				hint: 'abcd'
			})
			.run();
		expect(() => userModelKey(db, alice)).toThrow(ModelKeyError);
		expect(modelKeyStatus(db, alice).error).toMatch(/Set it again/);
	});

	it('stays out of the account export', () => {
		storeKey(alice, ALICE_KEY);
		const stored = db.select().from(userModelKeys).get()!.credentials;
		const exported = JSON.stringify(exportAccount(db, alice));
		expect(exported).toContain('user_model_keys');
		expect(exported).not.toContain(stored);
		expect(exported).not.toContain(ALICE_KEY);
		const rows = exportAccount(db, alice).tables.user_model_keys!;
		expect(rows[0]).not.toHaveProperty('credentials');
	});

	it('lifts the admin’s budget limit: the user pays', () => {
		setDefaultQuotas(db, { maxAiBudgetUsd: 5 });
		expect(() => setAiBudget(db, alice, 50)).toThrow();
		storeKey(alice, ALICE_KEY);
		expect(setAiBudget(db, alice, 50)).toBe(50);
		expect(aiBudget(db, alice)).toBe(50);
	});
});

describe('calls with a user’s own key', () => {
	it('go out with the user’s key; others use the instance’s', async () => {
		storeKey(alice, ALICE_KEY);
		const api = completions();
		const client = new OpenRouter({ db, apiKey: INSTANCE_KEY, fetch: api.fetch });
		await client.chat({ messages: [] }, { userIds: [alice], stage: 'summarize' });
		await client.chat({ messages: [] }, { userIds: [bob], stage: 'summarize' });
		expect(api.keys).toEqual([ALICE_KEY, INSTANCE_KEY]);

		const rows = db.select({ userId: aiCalls.userId, ownKey: aiCalls.ownKey }).from(aiCalls).all();
		expect(rows).toEqual([
			{ userId: alice, ownKey: true },
			{ userId: bob, ownKey: false }
		]);
		// Checking the ledger against the instance key counts only the instance's calls.
		expect(instanceSpentSince(db, new Date(0))).toEqual({ calls: 1, costUsd: 0.002 });
	});

	it('are never shared with users on the instance’s key', async () => {
		storeKey(alice, ALICE_KEY);
		const api = completions();
		const client = new OpenRouter({ db, apiKey: INSTANCE_KEY, fetch: api.fetch });
		await client.chat({ messages: [] }, { userIds: [bob, alice], stage: 'dedupe' });
		expect(api.keys).toEqual([INSTANCE_KEY]);
		expect(db.select({ userId: aiCalls.userId }).from(aiCalls).all()).toEqual([{ userId: bob }]);
	});

	it('note a key OpenRouter refuses', async () => {
		storeKey(alice, ALICE_KEY);
		const client = new OpenRouter({
			db,
			apiKey: INSTANCE_KEY,
			fetch: (async () =>
				Response.json({ error: { message: 'User not found' } }, { status: 401 })) as typeof fetch
		});
		await expect(
			client.chat({ messages: [] }, { userIds: [alice], stage: 's' })
		).rejects.toMatchObject({ status: 401 });
		expect(modelKeyStatus(db, alice).error).toMatch(/refused/);
	});

	it('note a key out of credit, and forget either once a call goes through (SI-576)', async () => {
		storeKey(alice, ALICE_KEY);
		const setAt = modelKeyStatus(db, alice).updatedAt;
		let status = 402;
		const client = new OpenRouter({
			db,
			apiKey: INSTANCE_KEY,
			fetch: (async (url: string, init: RequestInit) =>
				status === 200
					? completions().fetch(url, init)
					: Response.json(
							{ error: { message: 'Insufficient credits' } },
							{ status }
						)) as typeof fetch
		});
		await expect(
			client.chat({ messages: [] }, { userIds: [alice], stage: 's' })
		).rejects.toMatchObject({ status: 402 });
		expect(modelKeyStatus(db, alice).error).toMatch(/run out of credit/);
		// The note doesn't move when the key was set.
		expect(modelKeyStatus(db, alice).updatedAt).toEqual(setAt);

		// Other refusals, such as a model that's down, say nothing about the key.
		status = 503;
		db.update(userModelKeys).set({ lastError: null }).run();
		await expect(
			client.chat({ messages: [] }, { userIds: [alice], stage: 's' })
		).rejects.toMatchObject({ status: 503 });
		expect(modelKeyStatus(db, alice).error).toBeNull();

		status = 401;
		await expect(
			client.chat({ messages: [] }, { userIds: [alice], stage: 's' })
		).rejects.toMatchObject({ status: 401 });
		expect(modelKeyStatus(db, alice).error).toMatch(/revoked/);
		status = 200;
		await client.chat({ messages: [] }, { userIds: [alice], stage: 's' });
		expect(modelKeyStatus(db, alice).error).toBeNull();
	});

	it('get a new “set at” when the key is replaced', async () => {
		storeKey(alice, ALICE_KEY);
		db.update(userModelKeys)
			.set({ updatedAt: new Date(0), lastError: 'Refused' })
			.run();
		await setModelKey(db, alice, ALICE_KEY, { fetch: keyCheck([ALICE_KEY]).fetch });
		const status = modelKeyStatus(db, alice);
		expect(status.error).toBeNull();
		expect(status.updatedAt!.getTime()).toBeGreaterThan(0);
	});
});

describe('pipeline units', () => {
	const itemStage = { name: 'summarize', scope: 'item' } as PipelineStage;
	const userStage = { name: 'gate', scope: 'user' } as PipelineStage;

	it('give a user with their own key a unit of their own in an item stage', () => {
		const pairs = [
			{ itemId: 'i1', userId: 'a' },
			{ itemId: 'i1', userId: 'b' },
			{ itemId: 'i1', userId: 'c' }
		];
		const own = (userId: string) => userId === 'b';
		const units = unitsFor(itemStage, pairs, own);
		expect(units).toEqual([
			{ itemId: 'i1', userIds: ['a', 'c'] },
			{ itemId: 'i1', userIds: ['b'], ownKey: 'b' }
		]);
		// Their calls are memoized apart, so neither reuses the other's.
		expect(memoName(itemStage, units[0]!, 'k')).not.toBe(memoName(itemStage, units[1]!, 'k'));
		expect(memoName(itemStage, units[0]!, 'k')).toBe(JSON.stringify(['summarize', 'i1', 'k']));
		expect(unitsFor(userStage, pairs, own)).toHaveLength(3);
	});
});

describe('the chat with a user’s own key', () => {
	it('has a provider of its own that resolves only that user’s key', async () => {
		const models = chatModels({
			apiKey: INSTANCE_KEY,
			ownKeys: { users: () => [alice], key: (id) => (id === alice ? ALICE_KEY : null) }
		});
		const provider = ownKeyChatProvider(alice);
		const model = models.getModel(provider, 'anthropic/claude-haiku-5.5');
		expect(model?.provider).toBe(provider);
		expect((await models.getAuth(model!))?.auth.apiKey).toBe(ALICE_KEY);
		const shared = models.getModel('openrouter', 'anthropic/claude-haiku-5.5');
		expect((await models.getAuth(shared!))?.auth.apiKey).toBe(INSTANCE_KEY);
		expect(models.getModel(ownKeyChatProvider(bob), 'anthropic/claude-haiku-5.5')).toBeUndefined();
	});

	it('tells a refused key from pi-ai’s error messages (SI-576)', () => {
		// openai-completions, through the OpenAI SDK, and anthropic-messages, through Anthropic's.
		expect(refusedKeyStatus('401 User not found.')).toBe(401);
		expect(refusedKeyStatus('402 Insufficient credits. Add more using https://openrouter.ai')).toBe(
			402
		);
		expect(refusedKeyStatus('401 {"type":"error","error":{"message":"User not found."}}')).toBe(
			401
		);
		expect(refusedKeyStatus('402: {"error":{"message":"Insufficient credits"}}')).toBe(402);
		expect(refusedKeyStatus('OpenRouter (401): No auth credentials found')).toBe(401);
		// Anything else isn't about the key.
		expect(refusedKeyStatus('429 Rate limit exceeded')).toBeNull();
		expect(refusedKeyStatus('403 Your input was flagged')).toBeNull();
		expect(refusedKeyStatus('Context of 401 tokens is too long')).toBeNull();
		expect(refusedKeyStatus(undefined)).toBeNull();
	});

	it('doesn’t fall back to the instance’s key when the user’s is gone', async () => {
		const models = chatModels({
			apiKey: INSTANCE_KEY,
			ownKeys: { users: () => [alice], key: () => null }
		});
		const model = models.getModel(ownKeyChatProvider(alice), 'anthropic/claude-haiku-5.5');
		expect(await models.getAuth(model!)).toBeUndefined();
	});
});
