import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetExceededError } from '../../ai/openrouter.ts';
import type { Db } from '../../db/client.ts';
import { items, subscriptions, userItems } from '../../db/schema.ts';
import { addItems } from '../../services/items.ts';
import {
	assignKeywords,
	createKeyword,
	keywordsOfItem,
	updateKeyword
} from '../../services/keywords.ts';
import { subscribe } from '../../services/sources.ts';
import { updateSummarySettings } from '../../services/summaries.ts';
import { createUser, testDb } from '../../services/test-db.ts';
import type { StageAi, StageContext } from '../stage.ts';
import { keywordsFromChat, keywordsStage } from './keywords.ts';
import { SUMMARY_MODELS } from './summarize.ts';

let db: Db;
let alice: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const ARTICLE = 'Svelte 6 ships runes everywhere and drops stores from the docs. '.repeat(10);

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
});

function feed(texts: string[]) {
	const sourceId = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' }).source
		.id;
	addItems(
		db,
		sourceId,
		texts.map((_, i) => ({
			guid: `g${i}`,
			title: `Item ${i + 1}`,
			publishedAt: new Date(Date.UTC(2026, 10, 1 + i))
		}))
	);
	return texts.map((text, i) => {
		const id = db
			.select({ id: items.id })
			.from(items)
			.where(eq(items.guid, `g${i}`))
			.get()!.id;
		db.update(items).set({ text, textSource: 'article' }).where(eq(items.id, id)).run();
		return id;
	});
}

const chatResult = (content: string) => ({
	id: 'gen-luna',
	model: 'openai/gpt-6-luna-20261101',
	content,
	usage: { tokensIn: 900, tokensOut: 20, costUsd: 0.00005 }
});

function context(chat: StageAi['chat']): StageContext {
	return {
		db,
		signal: new AbortController().signal,
		now: () => NOW,
		once: (_unit, _key, call) => call(),
		ai: { chat, decide: () => Promise.reject(new Error('no decide expected')) }
	};
}

const names = (itemId: string) => keywordsOfItem(db, alice, itemId).map((k) => k.name);

describe('keywords stage', () => {
	it('gives the item keywords, offering the user’s own to reuse', async () => {
		const [first, second] = feed([ARTICLE, ARTICLE]);
		assignKeywords(db, alice, first!, ['Svelte', 'JavaScript'], NOW);
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve(chatResult(JSON.stringify({ keywords: ['Svelte', 'Runes'] })))
		);

		const outcomes = await keywordsStage().run(context(chat), [
			{ itemId: second!, userIds: [alice] }
		]);

		expect(outcomes).toEqual([{ status: 'done', note: 'Runes, Svelte' }]);
		expect(names(second!)).toEqual(['Runes', 'Svelte']);
		const [payers, request] = chat.mock.calls[0]!;
		expect(payers).toEqual({ itemId: second, userIds: [alice] });
		expect(request).toMatchObject({ models: SUMMARY_MODELS, reasoning: { enabled: false } });
		expect(request.messages[0]!.content).toContain('The reader’s keywords:\nJavaScript\nSvelte');
		expect(request.messages[0]!.content).toContain('New keywords in English');
		expect(request.messages[1]!.content).toContain('Title: Item 2');
	});

	it('asks for new keywords in the summary language', async () => {
		const [id] = feed([ARTICLE]);
		updateSummarySettings(db, alice, { language: 'de' });
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve(chatResult(JSON.stringify({ keywords: ['Svelte'] })))
		);
		await keywordsStage().run(context(chat), [{ itemId: id!, userIds: [alice] }]);
		expect(chat.mock.calls[0]![1].messages[0]!.content).toContain('New keywords in German');
		expect(chat.mock.calls[0]![1].messages[0]!.content).toContain('no keywords yet');
	});

	it('leaves out paused keywords from the offer and the item', async () => {
		const [id] = feed([ARTICLE]);
		const crypto = createKeyword(db, alice, { name: 'Crypto' });
		updateKeyword(db, alice, crypto.id, { paused: true });
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve(chatResult(JSON.stringify({ keywords: ['Crypto', 'Bitcoin'] })))
		);
		await keywordsStage().run(context(chat), [{ itemId: id!, userIds: [alice] }]);
		expect(chat.mock.calls[0]![1].messages[0]!.content).not.toContain('Crypto');
		expect(names(id!)).toEqual(['Bitcoin']);
	});

	it('skips items the gate filtered out, unless their source is always shown', async () => {
		const [id] = feed([ARTICLE]);
		db.update(userItems)
			.set({ gate: 'filtered' })
			.where(and(eq(userItems.itemId, id!), eq(userItems.userId, alice)))
			.run();
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve(chatResult(JSON.stringify({ keywords: ['Svelte'] })))
		);
		const stage = keywordsStage();
		expect(await stage.run(context(chat), [{ itemId: id!, userIds: [alice] }])).toEqual([
			{ status: 'skipped', note: 'Filtered out by the gate' }
		]);
		expect(chat).not.toHaveBeenCalled();

		db.update(subscriptions).set({ alwaysShow: true }).run();
		const [outcome] = await stage.run(context(chat), [{ itemId: id!, userIds: [alice] }]);
		expect(outcome).toMatchObject({ status: 'done' });
	});

	it('skips an item that left the stream', async () => {
		const chat = vi.fn<StageAi['chat']>();
		const outcomes = await keywordsStage().run(context(chat), [
			{ itemId: 'gone', userIds: [alice] }
		]);
		expect(outcomes).toEqual([{ status: 'skipped', note: 'The item left the stream.' }]);
	});

	it('is skipped for the budget and fails on an answer that isn’t JSON', async () => {
		const [id] = feed([ARTICLE]);
		const unit = { itemId: id!, userIds: [alice] };
		const over = await keywordsStage().run(
			context(() => Promise.reject(new BudgetExceededError())),
			[unit]
		);
		expect(over[0]).toMatchObject({ status: 'skipped', reason: 'budget' });
		const bad = await keywordsStage().run(
			context(() => Promise.resolve(chatResult('Svelte, Runes'))),
			[unit]
		);
		expect(bad[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('JSON') });
	});
});

describe('keywordsFromChat', () => {
	it('tidies the names, drops duplicates and empty ones, keeps five', () => {
		const content = JSON.stringify({
			keywords: ['#Svelte', 'svelte', ' ', 3, 'A', 'B', 'C', 'D', 'E']
		});
		expect(keywordsFromChat('m', content)).toEqual(['Svelte', 'A', 'B', 'C', 'D']);
		expect(keywordsFromChat('m', '{}')).toEqual([]);
	});
});
