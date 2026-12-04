import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../db/client.ts';
import { items, stories, subscriptions, userItems } from '../../db/schema.ts';
import { addItems, stream, unreadCount, updateItemState } from '../../services/items.ts';
import { rankBreakdown, rankingSettings, rankKeyOf } from '../../services/ranking.ts';
import { subscribe, unsubscribe } from '../../services/sources.ts';
import { titleSimilarity } from '../../services/stories.ts';
import { createUser, testDb } from '../../services/test-db.ts';
import type { StageAi, StageContext, StageUnit } from '../stage.ts';
import { dedupeStage, sameStoryFromChat, sameStoryFromJev, SAME_THRESHOLD } from './dedupe.ts';

let db: Db;
let alice: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const TEXT =
	'Jensen Huang steps down as Nvidia CEO after 33 years, the company said on Monday. '.repeat(4);

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
});

let feeds = 0;
/** A source alice follows, with one item. Returns the item's ID. */
function post(
	title: string,
	options: { url?: string; hoursAgo?: number; text?: string; userId?: string } = {}
): string {
	const n = ++feeds;
	const sourceId = subscribe(db, options.userId ?? alice, {
		type: 'rss',
		url: `https://site${n}.test/feed`
	}).source.id;
	addItems(db, sourceId, [
		{
			guid: `g${n}`,
			title,
			url: options.url ?? `https://site${n}.test/${n}`,
			publishedAt: new Date(NOW.getTime() - (options.hoursAgo ?? 1) * 3_600_000)
		}
	]);
	const id = db
		.select({ id: items.id })
		.from(items)
		.where(eq(items.guid, `g${n}`))
		.get()!.id;
	db.update(items)
		.set({ text: options.text ?? TEXT, textSource: 'article' })
		.where(eq(items.id, id))
		.run();
	return id;
}

const decision = (same: number, sufficient = 0.95) => ({
	id: 'dec-1',
	model: 'typesafe/jev-1.14-20261014',
	answers: { same: { noul: same }, sufficient: { noul: sufficient } },
	usage: { tokensIn: 1300, tokensOut: 0, costUsd: 0.00006 }
});

function context(ai: Partial<StageAi>, once?: StageContext['once']): StageContext {
	return {
		db,
		signal: new AbortController().signal,
		now: () => NOW,
		once: once ?? ((_unit, _key, call) => call()),
		ai: {
			chat: ai.chat ?? (() => Promise.reject(new Error('no chat expected'))),
			decide: ai.decide ?? (() => Promise.reject(new Error('no decide expected')))
		}
	};
}

const unit = (itemId: string, userIds = [alice]): StageUnit => ({ itemId, userIds });
const storyOf = (itemId: string) =>
	db.select({ storyId: items.storyId }).from(items).where(eq(items.id, itemId)).get()!.storyId;

describe('dedupe stage', () => {
	it('joins an item with the same URL without a call', async () => {
		const first = post('Jensen Huang resigns from Nvidia', {
			url: 'https://nvidia.test/news',
			hoursAgo: 3
		});
		const second = post('Nvidia CEO steps down', { url: 'https://nvidia.test/news' });
		const decide = vi.fn<StageAi['decide']>();

		const outcomes = await dedupeStage().run(context({ decide }), [unit(second)]);

		expect(outcomes).toEqual([
			{ status: 'done', note: 'Same URL as “Jensen Huang resigns from Nvidia”' }
		]);
		expect(decide).not.toHaveBeenCalled();
		expect(storyOf(second)).toBe(storyOf(first));
		const story = db.select().from(stories).get()!;
		expect(story.title).toBe('Jensen Huang resigns from Nvidia');
		expect(db.select().from(items).where(eq(items.id, second)).get()).toMatchObject({
			storyMatch: 'url',
			storySame: null
		});
	});

	it('asks jev about items whose titles share names, and joins at the threshold', async () => {
		const first = post('Jensen Huang resigns from Nvidia', { hoursAgo: 5 });
		const second = post('Nvidia-Chef Jensen Huang tritt nach 33 Jahren zurück');
		post('A quiet week for the garden', { hoursAgo: 2 });
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(decision(0.98)));

		const outcomes = await dedupeStage().run(context({ decide }), [unit(second)]);

		expect(outcomes[0]).toEqual({
			status: 'done',
			note: 'Same story as “Jensen Huang resigns from Nvidia”: 98 %'
		});
		expect(decide).toHaveBeenCalledTimes(1);
		const [payer, request] = decide.mock.calls[0]!;
		expect(payer).toEqual(unit(second));
		expect(request.state).toMatchObject({
			candidate: { title: 'Nvidia-Chef Jensen Huang tritt nach 33 Jahren zurück' },
			existing: {
				title: 'Jensen Huang resigns from Nvidia',
				developments: [{ title: 'Jensen Huang resigns from Nvidia' }]
			}
		});
		expect(Object.keys(request.questions)).toEqual(['same', 'sufficient']);
		expect(storyOf(second)).toBe(storyOf(first));
		expect(db.select().from(items).where(eq(items.id, second)).get()).toMatchObject({
			storyMatch: 'jev',
			storySame: 0.98
		});
	});

	it('keeps items apart below the threshold, or when the texts are too thin', async () => {
		post('Nvidia ships new Jetson boards', { hoursAgo: 5 });
		const second = post('Nvidia earnings beat expectations');
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(decision(0.2)));
		expect(await dedupeStage().run(context({ decide }), [unit(second)])).toEqual([
			{ status: 'done', note: 'No same story among 1 checked, closest 20 %' }
		]);
		expect(storyOf(second)).toBeNull();

		const third = post('Nvidia earnings: a teaser');
		const thin = vi.fn<StageAi['decide']>(() => Promise.resolve(decision(0.9, 0.3)));
		await dedupeStage().run(context({ decide: thin }), [unit(third)]);
		expect(storyOf(third)).toBeNull();
	});

	it('makes no call without candidates: other words, the same source, or too far apart', async () => {
		post('Jensen Huang resigns from Nvidia', { hoursAgo: 24 * 5 });
		const item = post('Nvidia CEO Jensen Huang resigns');
		post('Gardening in November');
		const decide = vi.fn<StageAi['decide']>();
		expect(await dedupeStage().run(context({ decide }), [unit(item)])).toEqual([
			{ status: 'done', note: 'No other coverage' }
		]);
		expect(decide).not.toHaveBeenCalled();
	});

	it('only compares with items in the readers’ streams', async () => {
		const bob = createUser(db, 'bob');
		post('Jensen Huang resigns from Nvidia', { hoursAgo: 2, userId: bob });
		const item = post('Nvidia CEO Jensen Huang resigns');
		const decide = vi.fn<StageAi['decide']>();
		await dedupeStage().run(context({ decide }), [unit(item)]);
		expect(decide).not.toHaveBeenCalled();
	});

	it('sends jev only the story’s items in the readers’ streams', async () => {
		const bob = createUser(db, 'bob');
		const bobs = post('Nvidia CEO Jensen Huang resigns, sources say', {
			hoursAgo: 6,
			userId: bob
		});
		const first = post('Jensen Huang resigns from Nvidia', { hoursAgo: 5 });
		// Bob's item and Alice's are in one story.
		db.update(items).set({ storyId: null }).run();
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(decision(0.95)));
		await dedupeStage().run(context({ decide }), [unit(first, [alice, bob])]);
		expect(storyOf(first)).toBe(storyOf(bobs));

		const item = post('Jensen Huang leaves Nvidia');
		await dedupeStage().run(context({ decide }), [unit(item)]);
		const state = decide.mock.calls.at(-1)![1].state as {
			existing: { developments: { title: string }[] };
		};
		expect(state.existing.developments.map((d) => d.title)).toEqual([
			'Jensen Huang resigns from Nvidia'
		]);
	});

	it('runs a batch oldest first, so two new items of one story make one story', async () => {
		const first = post('Jensen Huang resigns from Nvidia', { hoursAgo: 4 });
		const second = post('Nvidia CEO Jensen Huang steps down', { hoursAgo: 3 });
		const third = post('Jensen Huang leaves Nvidia after 33 years', { hoursAgo: 2 });
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(decision(0.95)));

		// Newest first in the batch: the stage still starts with the oldest.
		await dedupeStage().run(context({ decide }), [unit(third), unit(second), unit(first)]);

		expect(storyOf(first)).not.toBeNull();
		expect(storyOf(second)).toBe(storyOf(first));
		expect(storyOf(third)).toBe(storyOf(first));
		expect(db.select().from(stories).all()).toHaveLength(1);
		// The third compared with the story, not with each of its items.
		const last = decide.mock.calls.at(-1)![1].state as { existing: { developments: unknown[] } };
		expect(last.existing.developments).toHaveLength(2);
	});

	it('names the memo after the candidate story, and changes nothing when run again', async () => {
		post('Jensen Huang resigns from Nvidia', { hoursAgo: 5 });
		const item = post('Nvidia CEO Jensen Huang resigns');
		const keys: string[] = [];
		const once: StageContext['once'] = (_unit, key, call) => {
			keys.push(key);
			return call();
		};
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(decision(0.9)));
		await dedupeStage().run(context({ decide }, once), [unit(item)]);
		expect(keys).toHaveLength(1);
		expect(keys[0]).toMatch(/^same:[\w-]+$/);

		const story = storyOf(item);
		expect(await dedupeStage().run(context({ decide }), [unit(item)])).toEqual([
			{ status: 'done', note: 'In a story already' }
		]);
		expect(storyOf(item)).toBe(story);
		expect(decide).toHaveBeenCalledTimes(1);
	});

	it('asks GPT-6 Luna when jev fails', async () => {
		const first = post('Jensen Huang resigns from Nvidia', { hoursAgo: 5 });
		const item = post('Nvidia CEO Jensen Huang resigns');
		const log = vi.fn();
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve({
				id: 'gen-1',
				model: 'openai/gpt-6-luna-20261101',
				content: JSON.stringify({ same: true, sufficient: true }),
				usage: { tokensIn: 500, tokensOut: 10, costUsd: 0.00003 }
			})
		);
		const outcomes = await dedupeStage({ log }).run(
			context({ decide: () => Promise.reject(new Error('jev is down')), chat }),
			[unit(item)]
		);
		expect(outcomes[0]).toMatchObject({ status: 'done' });
		expect((outcomes[0] as { note: string }).note).toContain('jev failed');
		expect(storyOf(item)).toBe(storyOf(first));
		expect(log).toHaveBeenCalledOnce();
	});

	it('skips items the gate filtered out for every reader', async () => {
		post('Jensen Huang resigns from Nvidia', { hoursAgo: 5 });
		const item = post('Nvidia CEO Jensen Huang resigns');
		db.update(userItems).set({ gate: 'filtered' }).where(eq(userItems.itemId, item)).run();
		expect(await dedupeStage().run(context({}), [unit(item)])).toEqual([
			{ status: 'skipped', note: 'Filtered out by the gate' }
		]);
	});
});

describe('answers', () => {
	it('reads jev’s probabilities and the fallback’s yes or no', () => {
		expect(sameStoryFromJev('jev', decision(0.4321).answers)).toEqual({
			model: 'jev',
			engine: 'jev',
			same: 0.432,
			sufficient: 0.95
		});
		expect(() => sameStoryFromJev('jev', {})).toThrow('no same-story answer');
		expect(sameStoryFromChat('luna', '{"same":false,"sufficient":true}')).toMatchObject({
			same: 0,
			sufficient: 1
		});
		expect(() => sameStoryFromChat('luna', 'nope')).toThrow('no valid JSON');
		expect(SAME_THRESHOLD).toBe(0.5);
	});

	it('compares titles by shared words, or one shared name', () => {
		expect(
			titleSimilarity(
				'Jensen Huang resigns from Nvidia',
				'Nvidia-Chef Jensen Huang tritt nach 33 Jahren zurück'
			)
		).toBe(0.75);
		expect(titleSimilarity('Nvidia earnings', 'Nvidia ships boards')).toBeGreaterThan(0);
		// One short or lower-case word isn't enough.
		expect(titleSimilarity('The best garden tools', 'Garden party ideas')).toBe(0);
		expect(titleSimilarity('How to cook rice', 'How to cook pasta')).toBe(0);
	});
});

describe('stories in the stream', () => {
	async function story() {
		const first = post('Jensen Huang resigns from Nvidia', { hoursAgo: 5 });
		const second = post('Nvidia CEO Jensen Huang resigns', { hoursAgo: 3 });
		const third = post('Jensen Huang leaves Nvidia', { hoursAgo: 1 });
		const other = post('A quiet week for the garden', { hoursAgo: 2 });
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(decision(0.95)));
		await dedupeStage().run(context({ decide }), [unit(second), unit(third)]);
		return { first, second, third, other };
	}

	it('shows a story once, as its earliest item, with the other sources', async () => {
		const { first, second, third, other } = await story();
		const entries = stream(db, alice);
		expect(entries.map((e) => e.itemId)).toEqual([other, first]);
		const card = entries.find((e) => e.itemId === first)!;
		expect(card.storySize).toBe(3);
		expect(card.alsoCoveredBy.map((m) => m.itemId)).toEqual([second, third]);
		expect(card.alsoCoveredBy[0]).toMatchObject({
			title: 'Nvidia CEO Jensen Huang resigns',
			sourceTitle: expect.any(String),
			publishedAt: expect.any(Date)
		});
		expect(entries.find((e) => e.itemId === other)!).toMatchObject({
			storySize: 1,
			alsoCoveredBy: []
		});
		expect(unreadCount(db, alice)).toBe(2);
	});

	it('shows a split item on its own, and the story goes on without it', async () => {
		const { first, second, third, other } = await story();
		expect(updateItemState(db, alice, first, { storySplit: true })).toBe(true);
		const entries = stream(db, alice);
		expect(entries.map((e) => e.itemId)).toEqual([other, second, first]);
		expect(entries.find((e) => e.itemId === second)!.alsoCoveredBy.map((m) => m.itemId)).toEqual([
			third
		]);
		expect(entries.find((e) => e.itemId === first)!).toMatchObject({
			storySplit: true,
			storySize: 1
		});
		expect(unreadCount(db, alice)).toBe(3);
	});

	it('lets the next item stand for the story when the first is filtered out or unfollowed', async () => {
		const { first, second, other } = await story();
		db.update(userItems).set({ gate: 'filtered' }).where(eq(userItems.itemId, first)).run();
		expect(stream(db, alice).map((e) => e.itemId)).toEqual([other, second]);

		const sourceId = db.select().from(items).where(eq(items.id, second)).get()!.sourceId;
		const subscription = db
			.select()
			.from(subscriptions)
			.where(eq(subscriptions.sourceId, sourceId))
			.get()!;
		expect(unsubscribe(db, alice, subscription.id)).toBe(true);
		expect(stream(db, alice).map((e) => e.itemId)).toHaveLength(2);
		expect(stream(db, alice).find((e) => e.itemId !== other)!.storySize).toBe(1);
	});

	it('ranks a story by how many sources carry it', async () => {
		const { first } = await story();
		const settings = rankingSettings(db, alice);
		const entry = stream(db, alice, { sort: 'foryou' }).find((e) => e.itemId === first)!;
		expect(entry.rank!.story).toBeCloseTo(Math.log2(3));
		expect(rankBreakdown({ ...entry, storySize: 16 }, settings).story).toBe(2);
		// SQL's key and TypeScript's agree, with the story's part.
		expect(Math.abs(entry.sortKey! - rankKeyOf(entry, settings))).toBeLessThanOrEqual(1);
	});
});
