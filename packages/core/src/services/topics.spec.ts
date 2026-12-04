import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { recordAiCall } from '../ai/ledger.ts';
import type { AiClient, ChatRequest } from '../ai/openrouter.ts';
import type { Db } from '../db/client.ts';
import { items, keywords, topics } from '../db/schema.ts';
import { addItems, markAllRead, stream, unreadCount } from './items.ts';
import { assignKeywords, deleteKeyword, listKeywords } from './keywords.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';
import { NoModelKeyError } from './model-keys.ts';
import { recordingOpenRouter, storeModelKey } from './test-openrouter.ts';
import {
	applyTopics,
	getTopic,
	groupTopics,
	listTopics,
	MAX_TOPICS,
	TOPICS_DAILY_CAP,
	TOPICS_STAGE,
	TopicError,
	topicsChat,
	topicsFromChat,
	topicsStatus
} from './topics.ts';

let db: Db;
let alice: string;
let bob: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const HOUR = 3_600_000;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

/** A feed alice follows with an item per keyword list. Returns the item IDs in that order. */
function itemsWith(lists: string[][], userId = alice) {
	const sourceId = subscribe(db, userId, { type: 'rss', url: 'https://example.test/feed' }).source
		.id;
	addItems(
		db,
		sourceId,
		lists.map((_, i) => ({
			guid: `g${i}`,
			title: `Item ${i + 1}`,
			publishedAt: new Date(Date.UTC(2026, 10, 1 + i))
		}))
	);
	return lists.map((names, i) => {
		const id = db
			.select({ id: items.id })
			.from(items)
			.where(eq(items.guid, `g${i}`))
			.get()!.id;
		assignKeywords(db, userId, id, names, NOW);
		return id;
	});
}

const ART = { name: 'Art', keywords: ['Painting', 'Photography'] };
const BUILDINGS = { name: 'Architecture', keywords: ['Bauhaus'] };
const topicNames = (userId = alice) => listTopics(db, userId).map((t) => t.name);

describe('topicsFromChat', () => {
	it('tidies names, joins topics of the same name and places a keyword once', () => {
		const content = JSON.stringify({
			topics: [
				{ name: ' #Art. ', keywords: ['Painting', ' Photography '] },
				{ name: 'art', keywords: ['Museums', 'painting'] },
				{ name: 'Empty', keywords: [] },
				{ name: '', keywords: ['Lost'] },
				{ name: 'Architecture', keywords: ['Bauhaus', 7] }
			]
		});
		expect(topicsFromChat('m', content)).toEqual([
			{ name: 'Art', keywords: ['Painting', 'Photography', 'Museums'] },
			{ name: 'Architecture', keywords: ['Bauhaus'] }
		]);
	});

	it(`keeps at most ${MAX_TOPICS} topics`, () => {
		const content = JSON.stringify({
			topics: Array.from({ length: 30 }, (_, i) => ({ name: `T${i}`, keywords: [`K${i}`] }))
		});
		expect(topicsFromChat('m', content)).toHaveLength(MAX_TOPICS);
	});

	it('throws on an answer that is not JSON', () => {
		expect(() => topicsFromChat('m', 'Sure! Here are')).toThrow('m returned no valid JSON.');
	});
});

describe('topicsChat', () => {
	it('lists the keywords and the current topics, in the language asked', () => {
		const request = topicsChat(['Painting', 'Bauhaus'], ['Art'], 'German');
		const [system, user] = request.messages;
		expect(system!.content).toContain('The reader’s current topics:\nArt');
		expect(system!.content).toContain('New topic names in German.');
		expect(user!.content).toBe('Keywords:\nPainting\nBauhaus');
	});
});

describe('applyTopics', () => {
	it('puts keywords in their topics, counts items and lists the biggest first', () => {
		itemsWith([['Painting'], ['Photography', 'Painting'], ['Bauhaus'], ['Svelte']]);
		expect(applyTopics(db, alice, [BUILDINGS, ART])).toBe(2);

		const [art, buildings] = listTopics(db, alice);
		expect(art).toMatchObject({ name: 'Art', itemCount: 2 });
		expect(art!.keywords.map((k) => [k.name, k.itemCount])).toEqual([
			['Painting', 2],
			['Photography', 1]
		]);
		expect(buildings).toMatchObject({ name: 'Architecture', itemCount: 1 });
	});

	it('keeps a topic’s id when its name stays, and deletes topics no longer named', () => {
		itemsWith([['Painting'], ['Photography'], ['Bauhaus']]);
		applyTopics(db, alice, [ART, BUILDINGS]);
		const art = listTopics(db, alice).find((t) => t.name === 'Art')!;

		applyTopics(db, alice, [{ name: 'ART', keywords: ['Painting', 'Bauhaus'] }]);
		expect(listTopics(db, alice)).toEqual([
			{ id: art.id, name: 'ART', itemCount: 2, keywords: expect.any(Array) }
		]);
		expect(db.select().from(topics).all()).toHaveLength(1);
		const photography = listKeywords(db, alice).find((k) => k.name === 'Photography')!;
		expect(
			db.select({ t: keywords.topicId }).from(keywords).where(eq(keywords.id, photography.id)).get()
				?.t
		).toBeNull();
	});

	it('ignores names that are not the user’s keywords, and other users’ topics', () => {
		itemsWith([['Painting']]);
		itemsWith([['Painting']], bob);
		applyTopics(db, bob, [ART]);
		expect(applyTopics(db, alice, [{ name: 'Made up', keywords: ['Nothing'] }, ART])).toBe(1);
		expect(topicNames()).toEqual(['Art']);
		expect(topicNames(bob)).toEqual(['Art']);
		expect(listTopics(db, alice)[0]!.id).not.toBe(listTopics(db, bob)[0]!.id);
		expect(getTopic(db, alice, listTopics(db, bob)[0]!.id)).toBeUndefined();
	});

	it('drops a keyword from its topic when the keyword is deleted', () => {
		itemsWith([['Painting'], ['Bauhaus']]);
		applyTopics(db, alice, [ART, BUILDINGS]);
		const bauhaus = listKeywords(db, alice).find((k) => k.name === 'Bauhaus')!;
		deleteKeyword(db, alice, bauhaus.id);
		expect(topicNames()).toEqual(['Art']);
	});
});

describe('the stream by topic', () => {
	it('keeps the items with any keyword of the topic, in counts and mark all as read', () => {
		const [painting, photography, bauhaus] = itemsWith([
			['Painting'],
			['Photography', 'Bauhaus'],
			['Bauhaus']
		]);
		applyTopics(db, alice, [ART, BUILDINGS]);
		const art = listTopics(db, alice).find((t) => t.name === 'Art')!;

		expect(stream(db, alice, { topicId: art.id }).map((e) => e.itemId)).toEqual([
			photography,
			painting
		]);
		expect(unreadCount(db, alice, { topicId: art.id })).toBe(2);
		expect(markAllRead(db, alice, undefined, { topicId: art.id, now: NOW })).toBe(2);
		expect(stream(db, alice, { unreadOnly: true }).map((e) => e.itemId)).toEqual([bauhaus]);
	});

	it('shows nothing for another user’s topic', () => {
		itemsWith([['Painting']]);
		itemsWith([['Painting']], bob);
		applyTopics(db, bob, [ART]);
		expect(stream(db, alice, { topicId: listTopics(db, bob)[0]!.id })).toEqual([]);
	});
});

/** An AI that answers every chat with these topics, and records the call as OpenRouter does. */
function fakeAi(answer: unknown, seen: ChatRequest[] = []): AiClient {
	let n = 0;
	return {
		decide: () => Promise.reject(new Error('no decide')),
		chat: async (request, payer) => {
			seen.push(request);
			recordAiCall(db, {
				callId: `call-${++n}`,
				userIds: payer.userIds,
				stage: payer.stage,
				kind: 'model',
				model: 'luna',
				tokensIn: 100,
				tokensOut: 50,
				costUsd: 0.001,
				at: NOW
			});
			return {
				id: `call-${n}`,
				model: 'luna',
				content: JSON.stringify(answer),
				usage: { tokensIn: 100, tokensOut: 50, costUsd: 0.001 }
			};
		}
	};
}

const FIVE = [['Painting'], ['Photography', 'Painting'], ['Bauhaus'], ['Museums'], ['Svelte']];

describe('groupTopics', () => {
	it('asks once with the keywords, most used first, and stores the topics', async () => {
		itemsWith(FIVE);
		const seen: ChatRequest[] = [];
		const result = await groupTopics(
			db,
			fakeAi({ topics: [ART, { name: 'Architecture', keywords: ['Bauhaus', 'Museums'] }] }, seen),
			alice,
			NOW
		);

		expect(result).toEqual({ topics: 2, ungrouped: 1, costUsd: 0.001, model: 'luna' });
		expect(seen).toHaveLength(1);
		expect(seen[0]!.messages[1]!.content.split('\n').slice(0, 2)).toEqual([
			'Keywords:',
			'Painting'
		]);
		expect(topicNames()).toEqual(['Architecture', 'Art']);
	});

	it('needs a few keywords with items first', async () => {
		itemsWith([['Painting'], ['Bauhaus']]);
		await expect(groupTopics(db, fakeAi({ topics: [] }), alice, NOW)).rejects.toThrow(TopicError);
	});

	it(`stops after ${TOPICS_DAILY_CAP} groupings in 24 hours`, async () => {
		itemsWith(FIVE);
		const ai = fakeAi({ topics: [ART] });
		for (let i = 0; i < TOPICS_DAILY_CAP; i++) await groupTopics(db, ai, alice, NOW);
		await expect(groupTopics(db, ai, alice, NOW)).rejects.toMatchObject({ kind: 'too_many' });
	});
});

describe('topicsStatus', () => {
	it('is due before the first grouping, once there are enough keywords', async () => {
		itemsWith(FIVE.slice(0, 2));
		expect(topicsStatus(db, alice, NOW)).toEqual({ groupedAt: null, ungrouped: 2, due: false });
	});

	it('is due again a day later, only when new keywords wait for a topic', async () => {
		itemsWith(FIVE);
		expect(topicsStatus(db, alice, NOW).due).toBe(true);
		const everything = { name: 'All', keywords: FIVE.flat() };
		await groupTopics(db, fakeAi({ topics: [everything] }), alice, NOW);

		const later = new Date(NOW.getTime() + 25 * HOUR);
		expect(topicsStatus(db, alice, NOW)).toEqual({ groupedAt: NOW, ungrouped: 0, due: false });
		expect(topicsStatus(db, alice, later).due).toBe(false);

		const svelte = listKeywords(db, alice).find((k) => k.name === 'Svelte')!;
		db.update(keywords).set({ topicId: null }).where(eq(keywords.id, svelte.id)).run();
		expect(topicsStatus(db, alice, new Date(NOW.getTime() + HOUR))).toMatchObject({
			ungrouped: 1,
			due: false
		});
		expect(topicsStatus(db, alice, later).due).toBe(true);
	});

	it('records groupings in the ledger under their own stage', async () => {
		itemsWith(FIVE);
		await groupTopics(db, fakeAi({ topics: [ART] }), alice, NOW);
		expect(topicsStatus(db, alice, NOW).groupedAt).toEqual(NOW);
		expect(TOPICS_STAGE).toBe('topics');
	});
});

describe('grouping without the right to use AI (SI-578)', () => {
	it('calls nothing for a reader without a key, and goes out on their own key once set', async () => {
		itemsWith(FIVE);
		const { ai, keys } = recordingOpenRouter(db, { content: JSON.stringify({ topics: [ART] }) });
		await expect(groupTopics(db, ai, alice, NOW)).rejects.toBeInstanceOf(NoModelKeyError);
		expect(keys).toEqual([]);
		expect(topicNames()).toEqual([]);
		storeModelKey(db, alice, 'sk-or-v1-alice-own-key-0000000000000abcd');
		await groupTopics(db, ai, alice, NOW);
		expect(keys).toEqual(['sk-or-v1-alice-own-key-0000000000000abcd']);
		expect(topicNames()).toEqual(['Art']);
	});
});
