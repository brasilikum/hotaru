import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetExceededError, OpenRouter, type ChatRequest } from '../../ai/openrouter.ts';
import { encryptSecret } from '../../crypto/secrets.ts';
import { hasModelKey } from '../../services/model-keys.ts';
import { memoName, unitsFor } from '../task.ts';
import type { Db } from '../../db/client.ts';
import {
	aiCalls,
	itemSummaries,
	items,
	userItems,
	userModelKeys,
	type SourceType
} from '../../db/schema.ts';
import { gateSettings, updateGateSettings } from '../../services/gate.ts';
import { addItems, getItem, stream } from '../../services/items.ts';
import { subscribe } from '../../services/sources.ts';
import {
	DEFAULT_SUMMARY_LANGUAGE,
	itemSummary,
	summarySettings,
	updateSummarySettings
} from '../../services/summaries.ts';
import { createUser, testDb } from '../../services/test-db.ts';
import type { StageAi, StageContext, StageUnit } from '../stage.ts';
import { SUMMARY_MODELS, summarizeStage, summaryFromChat } from './summarize.ts';

let db: Db;
let alice: string;
let bob: string;
const NOW = new Date(Date.UTC(2026, 10, 14, 12));
const ARTICLE = 'Svelte 6 ships runes everywhere and drops stores from the docs. '.repeat(10);

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice', 'admin');
	bob = createUser(db, 'bob', 'admin');
});

/** A feed the users follow, with one item per text. Returns the item IDs in order. */
function feed(
	texts: (string | null)[],
	{
		users = [alice],
		type = 'rss' as SourceType,
		url = 'https://example.test/feed',
		textSource = 'article' as 'article' | 'transcript' | 'description'
	} = {}
) {
	let sourceId = '';
	for (const user of users) sourceId = subscribe(db, user, { type, url }).source.id;
	addItems(
		db,
		sourceId,
		texts.map((_, i) => ({
			guid: `${url}#${i}`,
			url: `${url}/${i}`,
			title: `Item ${i + 1}`,
			publishedAt: new Date(Date.UTC(2026, 10, 1 + i))
		}))
	);
	return texts.map((text, i) => {
		const id = db
			.select({ id: items.id })
			.from(items)
			.where(eq(items.guid, `${url}#${i}`))
			.get()!.id;
		db.update(items).set({ text, textSource }).where(eq(items.id, id)).run();
		return id;
	});
}

const answer = (summary: string, extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		summary,
		key_points: ['Stores are gone from the docs.', 'Runes work in .svelte.ts files.'],
		language: 'en',
		...extra
	});

const chatResult = (content: string) => ({
	id: 'gen-luna',
	model: 'openai/gpt-6-luna-20261101',
	content,
	usage: { tokensIn: 2400, tokensOut: 90, costUsd: 0.0002 }
});

function context(ai: Partial<StageAi>): StageContext {
	return {
		db,
		signal: new AbortController().signal,
		now: () => NOW,
		once: (_unit, _key, call) => call(),
		ai: {
			chat: ai.chat ?? (() => Promise.reject(new Error('no chat expected'))),
			decide: ai.decide ?? (() => Promise.reject(new Error('no decide expected')))
		}
	};
}

const unit = (itemId: string, userIds = [alice]): StageUnit => ({ itemId, userIds });
const gate = (itemId: string, userId: string, verdict: 'passed' | 'filtered') =>
	db
		.update(userItems)
		.set({ gate: verdict })
		.where(and(eq(userItems.itemId, itemId), eq(userItems.userId, userId)))
		.run();

describe('summarize stage', () => {
	it('summarizes an item that passed the gate and shows it on the card', async () => {
		const [id] = feed([ARTICLE]);
		gate(id!, alice, 'passed');
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve(chatResult(answer('Svelte 6 makes runes the only way to hold state.')))
		);
		const outcomes = await summarizeStage().run(context({ chat }), [unit(id!)]);

		expect(outcomes).toEqual([
			{ status: 'done', note: 'en · 2 key points (openai/gpt-6-luna-20261101)' }
		]);
		const [payers, request] = chat.mock.calls[0]!;
		expect(payers).toEqual({ itemId: id, userIds: [alice] });
		expect(request).toMatchObject({ models: SUMMARY_MODELS, reasoning: { enabled: false } });
		expect(request.messages[0]!.content).toContain('in English, even if the item is in another');
		expect(request.messages[1]!.content).toContain('Title: Item 1');

		expect(stream(db, alice)[0]).toMatchObject({
			summary: 'Svelte 6 makes runes the only way to hold state.'
		});
		expect(itemSummary(db, alice, id!)).toEqual({
			summary: 'Svelte 6 makes runes the only way to hold state.',
			keyPoints: ['Stores are gone from the docs.', 'Runes work in .svelte.ts files.'],
			language: 'en',
			originalLanguage: 'en',
			model: 'openai/gpt-6-luna-20261101'
		});
		expect(getItem(db, alice, id!)?.summary).toBe(
			'Svelte 6 makes runes the only way to hold state.'
		);
	});

	it('summarizes items the gate hasn’t judged (the gate is off)', async () => {
		const [id] = feed([ARTICLE]);
		const chat = vi.fn<StageAi['chat']>(() => Promise.resolve(chatResult(answer('A summary.'))));
		const [outcome] = await summarizeStage().run(context({ chat }), [unit(id!)]);
		expect(outcome).toMatchObject({ status: 'done' });
		expect(chat).toHaveBeenCalledOnce();
	});

	it('skips items the gate filtered out, without a call', async () => {
		const [id] = feed([ARTICLE]);
		gate(id!, alice, 'filtered');
		const outcomes = await summarizeStage().run(context({}), [unit(id!)]);
		expect(outcomes).toEqual([{ status: 'skipped', note: 'Filtered out by the gate' }]);
		expect(stream(db, alice, { filteredOnly: true })[0]?.summary).toBeNull();
	});

	it('skips items with too little text, and videos without a transcript', async () => {
		const [short] = feed(['A teaser. Read more on the site.']);
		const [description] = feed([ARTICLE], {
			type: 'youtube',
			url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1',
			textSource: 'description'
		});
		const outcomes = await summarizeStage().run(context({}), [unit(short!), unit(description!)]);
		expect(outcomes).toEqual([
			{ status: 'skipped', note: 'Too little text: 32 characters' },
			{ status: 'skipped', note: 'A video without a transcript' }
		]);
	});

	it('summarizes a video from its transcript', async () => {
		const [id] = feed([ARTICLE], {
			type: 'youtube',
			url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC2',
			textSource: 'transcript'
		});
		const chat = vi.fn<StageAi['chat']>(() => Promise.resolve(chatResult(answer('A video.'))));
		await summarizeStage().run(context({ chat }), [unit(id!)]);
		expect(chat.mock.calls[0]![1].messages[0]!.content).toContain(
			'The text is the transcript of a video.'
		);
	});

	it('writes one summary per language, paid by the users who read it', async () => {
		const [id] = feed([ARTICLE], { users: [alice, bob] });
		updateSummarySettings(db, bob, { language: 'de' });
		const chat = vi.fn((_payers: StageUnit, request: ChatRequest) =>
			Promise.resolve(
				chatResult(
					request.messages[0]!.content.includes('in German')
						? answer('Svelte 6 macht Runes zum einzigen Weg.')
						: answer('Svelte 6 makes runes the only way.')
				)
			)
		);
		const [outcome] = await summarizeStage().run(context({ chat }), [unit(id!, [alice, bob])]);

		expect(chat).toHaveBeenCalledTimes(2);
		expect(chat.mock.calls.map(([payers]) => payers.userIds).toSorted()).toEqual(
			[[alice], [bob]].toSorted()
		);
		expect(outcome).toMatchObject({ status: 'done' });
		expect(stream(db, alice)[0]?.summary).toBe('Svelte 6 makes runes the only way.');
		expect(stream(db, bob)[0]?.summary).toBe('Svelte 6 macht Runes zum einzigen Weg.');
	});

	it('shares one call between users who read the same language', async () => {
		const [id] = feed([ARTICLE], { users: [alice, bob] });
		const chat = vi.fn<StageAi['chat']>(() => Promise.resolve(chatResult(answer('Shared.'))));
		await summarizeStage().run(context({ chat }), [unit(id!, [alice, bob])]);
		expect(chat).toHaveBeenCalledOnce();
		expect(chat.mock.calls[0]![0].userIds.toSorted()).toEqual([alice, bob].toSorted());
	});

	it('shows the summary it has after the user changes the language', async () => {
		const [id] = feed([ARTICLE]);
		const chat = vi.fn<StageAi['chat']>(() => Promise.resolve(chatResult(answer('In English.'))));
		await summarizeStage().run(context({ chat }), [unit(id!)]);
		updateSummarySettings(db, alice, { language: 'ja' });
		expect(stream(db, alice)[0]?.summary).toBe('In English.');
		expect(itemSummary(db, alice, id!)?.language).toBe('en');
	});

	it('keeps the item’s own language when asked to', async () => {
		const [id] = feed([ARTICLE]);
		updateSummarySettings(db, alice, { language: 'original' });
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve(chatResult(answer('Auf Deutsch.', { language: 'de' })))
		);
		const [outcome] = await summarizeStage().run(context({ chat }), [unit(id!)]);
		expect(chat.mock.calls[0]![1].messages[0]!.content).toContain(
			'in the language the item is written in'
		);
		expect(outcome).toMatchObject({ note: expect.stringContaining('Original language from de') });
		expect(db.select().from(itemSummaries).get()).toMatchObject({
			language: 'original',
			originalLanguage: 'de'
		});
	});

	it('skips the item for the budget', async () => {
		const [id] = feed([ARTICLE]);
		const chat = vi.fn<StageAi['chat']>(() => Promise.reject(new BudgetExceededError()));
		const [outcome] = await summarizeStage().run(context({ chat }), [unit(id!)]);
		expect(outcome).toMatchObject({ status: 'skipped', reason: 'budget' });
	});

	it('still summarizes for a language whose readers are within budget', async () => {
		const [id] = feed([ARTICLE], { users: [alice, bob] });
		updateSummarySettings(db, bob, { language: 'de' });
		const chat = vi.fn((payers: StageUnit) =>
			payers.userIds.includes(bob)
				? Promise.reject(new BudgetExceededError())
				: Promise.resolve(chatResult(answer('For Alice.')))
		);
		const [outcome] = await summarizeStage().run(context({ chat }), [unit(id!, [alice, bob])]);
		expect(outcome).toMatchObject({
			status: 'done',
			note: expect.stringContaining('1 language(s) over budget')
		});
		expect(stream(db, bob)[0]?.summary).toBe('For Alice.');
	});

	it('asks for the language again after the text', async () => {
		const [id] = feed([ARTICLE]);
		updateSummarySettings(db, alice, { language: 'de' });
		const chat = vi.fn<StageAi['chat']>(() => Promise.resolve(chatResult(answer('Kurz.'))));
		await summarizeStage().run(context({ chat }), [unit(id!)]);
		expect(chat.mock.calls[0]![1].messages[1]!.content).toMatch(
			/Write the summary and the key points in German, even if the item is in another language\.$/
		);
	});

	it('asks the other model when the summary comes back in another language', async () => {
		const [id] = feed([ARTICLE]);
		updateSummarySettings(db, alice, { language: 'de' });
		const chinese = answer('智利圣地亚哥的南美洲巴哈伊灵曦堂于2016年向公众开放。', {
			key_points: []
		});
		const chat = vi
			.fn<StageAi['chat']>()
			.mockResolvedValueOnce(chatResult(chinese))
			.mockResolvedValueOnce({
				...chatResult(answer('Der Bahá’í-Tempel in Santiago wird zehn Jahre alt.')),
				model: 'deepseek/deepseek-v4.1-flash'
			});
		const [outcome] = await summarizeStage().run(context({ chat }), [unit(id!)]);

		expect(chat).toHaveBeenCalledTimes(2);
		expect(chat.mock.calls[1]![1].models).toEqual(['deepseek/deepseek-v4.1-flash']);
		expect(outcome).toMatchObject({ status: 'done' });
		expect(itemSummary(db, alice, id!)).toMatchObject({
			language: 'de',
			summary: 'Der Bahá’í-Tempel in Santiago wird zehn Jahre alt.',
			model: 'deepseek/deepseek-v4.1-flash'
		});
	});

	it('keeps no summary when both models answer in another language', async () => {
		const [id] = feed([ARTICLE]);
		updateSummarySettings(db, alice, { language: 'de' });
		const arabic = answer('يزور فريق برنامج رحلة من جديد مدينة غيمهاي.', { key_points: [] });
		const chat = vi.fn<StageAi['chat']>(() => Promise.resolve(chatResult(arabic)));
		const [outcome] = await summarizeStage().run(context({ chat }), [unit(id!)]);

		expect(chat).toHaveBeenCalledTimes(2);
		expect(outcome).toEqual({
			status: 'failed',
			error: 'German: written in another language, not kept'
		});
		expect(itemSummary(db, alice, id!)).toBeNull();
	});

	it('fails the item when the model returns no summary', async () => {
		const [id] = feed([ARTICLE]);
		const chat = vi.fn<StageAi['chat']>(() => Promise.resolve(chatResult('{"summary":""}')));
		const [outcome] = await summarizeStage().run(context({ chat }), [unit(id!)]);
		expect(outcome).toEqual({
			status: 'failed',
			error: 'openai/gpt-6-luna-20261101 returned no summary.'
		});
	});
});

describe('summaryFromChat', () => {
	it('trims the answer, drops bullets, keeps five points and a valid language', () => {
		expect(
			summaryFromChat(
				'm',
				JSON.stringify({
					summary: '  Two\nlines. ',
					key_points: ['- one', '• two', '', 3, 'three', 'four', 'five', 'six'],
					language: 'English'
				})
			)
		).toEqual({
			model: 'm',
			summary: 'Two lines.',
			keyPoints: ['one', 'two', 'three', 'four', 'five'],
			originalLanguage: null
		});
	});

	it('throws on an answer that isn’t JSON', () => {
		expect(() => summaryFromChat('m', 'Sure! Here is')).toThrow('m returned no valid JSON.');
	});
});

describe('summary settings', () => {
	it('defaults to English and ignores unknown languages', () => {
		expect(summarySettings(db, alice)).toEqual({ language: DEFAULT_SUMMARY_LANGUAGE });
		expect(updateSummarySettings(db, alice, { language: 'de' })).toEqual({ language: 'de' });
		expect(updateSummarySettings(db, alice, { language: 'xx' as unknown as 'de' })).toEqual({
			language: 'de'
		});
	});

	it('keeps the other preferences', () => {
		updateGateSettings(db, alice, { interests: 'Svelte' });
		updateSummarySettings(db, alice, { language: 'fr' });
		expect(summarySettings(db, alice).language).toBe('fr');
		expect(gateSettings(db, alice).interests).toBe('Svelte');
	});
});

describe('summarize stage with a reader’s own OpenRouter key (SI-564)', () => {
	it('makes the own-key reader a call of their own, on their key, memoized apart', async () => {
		const ownKey = 'sk-or-v1-alice-own-key-0000000000000abcd';
		db.insert(userModelKeys)
			.values({ userId: alice, credentials: encryptSecret(ownKey), hint: 'abcd' })
			.run();
		const [id] = feed([ARTICLE], { users: [alice, bob] });
		const keys: string[] = [];
		const client = new OpenRouter({
			db,
			apiKey: 'instance-key',
			now: () => NOW,
			fetch: (async (_url: string, init: RequestInit) => {
				keys.push(String(new Headers(init.headers).get('authorization')).replace('Bearer ', ''));
				return Response.json({
					id: `gen-${keys.length}`,
					model: 'openai/gpt-6-luna-20261101',
					choices: [{ message: { content: answer('A summary.') } }],
					usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.002 }
				});
			}) as typeof fetch
		});
		const stage = summarizeStage();
		const memos = new Map<string, unknown>();
		const real: StageContext = {
			...context({}),
			once: async (u, key, call) => {
				const name = memoName(stage, u, key);
				if (!memos.has(name)) memos.set(name, await call());
				return memos.get(name) as never;
			},
			ai: {
				chat: (u, request) => client.chat(request, { userIds: u.userIds, stage: 'summarize' }),
				decide: () => Promise.reject(new Error('no decide expected'))
			}
		};
		const units = unitsFor(
			stage,
			[
				{ itemId: id!, userId: alice },
				{ itemId: id!, userId: bob }
			],
			(userId) => hasModelKey(db, userId)
		);
		expect(units).toHaveLength(2);

		const outcomes = await stage.run(real, units);
		expect(outcomes.map((o) => o.status)).toEqual(['done', 'done']);
		expect(keys).toEqual(['instance-key', ownKey]);
		expect(
			db
				.select({ userId: aiCalls.userId, ownKey: aiCalls.ownKey })
				.from(aiCalls)
				.all()
				.sort((a, b) => Number(a.ownKey) - Number(b.ownKey))
		).toEqual([
			{ userId: bob, ownKey: false },
			{ userId: alice, ownKey: true }
		]);
		expect(itemSummary(db, bob, id!)?.summary).toBe('A summary.');
	});
});
