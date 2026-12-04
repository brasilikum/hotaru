import { readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetExceededError, OpenRouterError, type DecisionRequest } from '../../ai/openrouter.ts';
import type { Db } from '../../db/client.ts';
import { items, subscriptions, userItems, type SourceType } from '../../db/schema.ts';
import {
	gateSettings,
	parseInterests,
	readerInterests,
	updateGateSettings
} from '../../services/gate.ts';
import {
	addItems,
	arrivedSince,
	filteredCount,
	markAllRead,
	stream,
	unreadCount,
	updateItemState
} from '../../services/items.ts';
import { searchItems } from '../../services/search.ts';
import { subscribe, updateSubscription } from '../../services/sources.ts';
import { createUser, testDb } from '../../services/test-db.ts';
import type { StageAi, StageContext, StageUnit } from '../stage.ts';
import { checkAnswersFor, createCheck, updateCheck } from '../../services/checks.ts';
import { gateStage } from './gate.ts';
import { FALLBACK_MODEL, JEV_MODEL, triageDecision } from './triage.ts';

let db: Db;
let alice: string;
let bob: string;
const NOW = new Date(Date.UTC(2026, 10, 14, 12));
const ARTICLE = 'A long article about Svelte runes and how they replace stores. '.repeat(4);

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

/** A feed the users follow, with one item per text. Returns the item IDs in order. */
function feed(
	texts: (string | null)[],
	{
		users = [alice],
		type = 'rss' as SourceType,
		url = 'https://example.test/feed',
		tags = ['Tech']
	} = {}
) {
	let sourceId = '';
	for (const user of users) sourceId = subscribe(db, user, { type, url, tags }).source.id;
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
		db.update(items).set({ text }).where(eq(items.id, id)).run();
		return id;
	});
}

const jevAnswer = (worth: number) => ({
	id: 'gen-jev',
	model: 'typesafe/jev-1.14-20261014',
	answers: {
		worth: { type: 'noul', noul: worth },
		hype: { type: 'score', score: 0.3, legend: { 0: 'a', 1: 'b', 2: 'c', 3: 'd' } },
		facts: { type: 'score', score: 1.5 },
		signal: { type: 'score', score: 3 }
	},
	usage: { tokensIn: 1200, tokensOut: 0, costUsd: 0.00005 }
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

const unit = (itemId: string, userId = alice): StageUnit => ({ itemId, userIds: [userId] });
const row = (itemId: string, userId = alice) =>
	db
		.select()
		.from(userItems)
		.where(and(eq(userItems.userId, userId), eq(userItems.itemId, itemId)))
		.get()!;
const silent = () => {};

describe('gate stage', () => {
	it('asks jev once per item and filters out items below the threshold', async () => {
		const [good, filler] = feed([ARTICLE, ARTICLE]);
		const decide = vi.fn((_unit: StageUnit, request: DecisionRequest) =>
			Promise.resolve(
				jevAnswer((request.state as { title: string }).title === 'Item 1' ? 0.82 : 0.2)
			)
		);
		const outcomes = await gateStage().run(context({ decide }), [unit(good!), unit(filler!)]);

		expect(decide).toHaveBeenCalledTimes(2);
		expect(outcomes).toEqual([
			{ status: 'done', note: 'Passed: worth 82 %, threshold 35 %' },
			{ status: 'done', note: 'Filtered: worth 20 %, threshold 35 %' }
		]);
		expect(row(good!)).toMatchObject({
			gate: 'passed',
			gateReason: 'worth',
			worth: 0.82,
			hype: 0.1,
			facts: 0.5,
			signal: 1,
			gateModel: 'typesafe/jev-1.14-20261014',
			gatedAt: NOW
		});
		expect(row(filler!)).toMatchObject({ gate: 'filtered', gateReason: 'worth', worth: 0.2 });
	});

	it('sends the Hotaru triage questions with the item and the user’s interests', async () => {
		const [id] = feed([ARTICLE]);
		updateGateSettings(db, alice, { interests: 'Svelte\nJapan, Typography' });
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(jevAnswer(0.9)));
		await gateStage().run(context({ decide }), [unit(id!)]);

		const request = decide.mock.calls[0]![1];
		expect(request.model).toBe(JEV_MODEL);
		expect(request.state).toMatchObject({
			title: 'Item 1',
			source: 'https://example.test/feed',
			excerpt: ARTICLE.trim(),
			reader_interests: ['Japan', 'Typography', 'Svelte'],
			taste_examples: []
		});
	});

	it('sends the user’s recent likes and dislikes as taste examples (SI-546)', async () => {
		const [liked, id] = feed([ARTICLE, ARTICLE]);
		updateItemState(db, alice, liked!, { vote: 1 }, NOW);
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(jevAnswer(0.9)));
		await gateStage().run(context({ decide }), [unit(id!)]);
		expect(decide.mock.calls[0]![1].state).toMatchObject({
			taste_examples: [{ title: 'Item 1', source: 'https://example.test/feed', verdict: 'liked' }]
		});
	});

	it('asks the same questions as the spike’s Hotaru triage command', () => {
		const command = JSON.parse(
			readFileSync(
				new URL(
					'../../../../../spikes/jev-bench/commands/hotaru/triage/command.json',
					import.meta.url
				),
				'utf8'
			)
		) as { model: string; questions: unknown };
		const request = triageDecision({
			title: 't',
			source: 's',
			publishedAt: NOW,
			excerpt: 'e',
			interests: []
		});
		expect(request.model).toBe(command.model);
		expect(request.questions).toEqual(command.questions);
	});

	it('lets items of an “always show” source through, scored but whatever their worth', async () => {
		const [id, teaser] = feed([ARTICLE, 'Listen now.']);
		const sub = db.select().from(subscriptions).where(eq(subscriptions.userId, alice)).get()!;
		updateSubscription(db, alice, sub.id, { alwaysShow: true });
		const decide = vi.fn(() => Promise.resolve(jevAnswer(0.05)));
		const outcomes = await gateStage().run(context({ decide }), [unit(id!), unit(teaser!)]);

		// SI-541: the call is only for the scores. Too little text: no call, no scores.
		expect(decide).toHaveBeenCalledTimes(1);
		expect(outcomes).toEqual([
			{ status: 'done', note: 'Always show: scored' },
			{ status: 'done', note: 'Always show: too little text to score' }
		]);
		expect(row(id!)).toMatchObject({
			gate: 'passed',
			gateReason: 'always_show',
			worth: 0.05,
			hype: 0.1,
			facts: 0.5,
			signal: 1
		});
		expect(row(teaser!)).toMatchObject({
			gate: 'passed',
			gateReason: 'always_show',
			worth: null,
			signal: null
		});
		// A new threshold leaves them alone: they pass whatever their worth.
		updateGateSettings(db, alice, { threshold: 0.5 });
		expect(row(id!).gate).toBe('passed');
	});

	it('filters out articles with too little text by a rule, but keeps such videos', async () => {
		const [teaser, empty] = feed(['Read more on our site.', null]);
		const [video] = feed([''], {
			type: 'youtube',
			url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1'
		});
		const outcomes = await gateStage().run(context({}), [
			unit(teaser!),
			unit(empty!),
			unit(video!)
		]);
		expect(outcomes).toEqual([
			{ status: 'done', note: 'Filtered: 22 characters of text' },
			{ status: 'done', note: 'Filtered: 0 characters of text' },
			{ status: 'done', note: 'Passed: a video with no text to judge' }
		]);
		expect(row(teaser!)).toMatchObject({ gate: 'filtered', gateReason: 'empty' });
		expect(row(video!)).toMatchObject({ gate: 'passed', gateReason: 'empty' });
	});

	it('reads the feed’s text when the extract stage stored none', async () => {
		const [id] = feed([null]);
		db.update(items)
			.set({ excerpt: `<p>${ARTICLE}</p>` })
			.where(eq(items.id, id!))
			.run();
		const decide = vi.fn(() => Promise.resolve(jevAnswer(0.9)));
		await gateStage().run(context({ decide }), [unit(id!)]);
		expect(decide).toHaveBeenCalledOnce();
	});

	it('asks GPT-6 Luna the same questions when jev fails', async () => {
		const [id] = feed([ARTICLE]);
		const log = vi.fn();
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve({
				id: 'gen-luna',
				model: FALLBACK_MODEL,
				content: '{"worth":false,"hype":3,"facts":0,"signal":0}',
				usage: { tokensIn: 800, tokensOut: 20, costUsd: 0.0001 }
			})
		);
		const outcomes = await gateStage({ log }).run(
			context({
				decide: () => Promise.reject(new OpenRouterError(503, 'jev is down')),
				chat
			}),
			[unit(id!)]
		);
		expect(outcomes).toEqual([
			{
				status: 'done',
				note: `Filtered: worth 0 %, threshold 35 % (${FALLBACK_MODEL}, jev failed)`
			}
		]);
		expect(chat.mock.calls[0]![1]).toMatchObject({
			model: FALLBACK_MODEL,
			reasoning: { enabled: false }
		});
		expect(log).toHaveBeenCalledWith(expect.stringContaining('jev is down'));
		expect(row(id!)).toMatchObject({
			gate: 'filtered',
			worth: 0,
			hype: 1,
			gateModel: FALLBACK_MODEL
		});
	});

	it('fails the item when jev and the fallback both fail, and leaves it in the stream', async () => {
		const [id] = feed([ARTICLE]);
		const outcomes = await gateStage({ log: silent }).run(
			context({
				decide: () => Promise.reject(new OpenRouterError(503, 'jev is down')),
				chat: () =>
					Promise.resolve({
						id: 'x',
						model: FALLBACK_MODEL,
						content: 'not json',
						usage: { tokensIn: 0, tokensOut: 0, costUsd: 0 }
					})
			}),
			[unit(id!)]
		);
		expect(outcomes).toEqual([
			{ status: 'failed', error: `${FALLBACK_MODEL} returned no valid JSON.` }
		]);
		expect(row(id!).gate).toBeNull();
		expect(stream(db, alice).map((i) => i.itemId)).toEqual([id]);
	});

	it('skips an item over the budget without asking the fallback', async () => {
		const [id] = feed([ARTICLE]);
		const chat = vi.fn();
		const outcomes = await gateStage().run(
			context({ decide: () => Promise.reject(new BudgetExceededError()), chat }),
			[unit(id!)]
		);
		expect(outcomes).toEqual([
			{ status: 'skipped', reason: 'budget', note: 'Over the monthly AI budget.' }
		]);
		expect(chat).not.toHaveBeenCalled();
		expect(row(id!).gate).toBeNull();
	});

	it('judges against the threshold saved while jev was answering', async () => {
		const [id] = feed([ARTICLE]);
		const decide = vi.fn<StageAi['decide']>(async () => {
			updateGateSettings(db, alice, { threshold: 0.5 });
			return jevAnswer(0.42);
		});
		const outcomes = await gateStage().run(context({ decide }), [unit(id!)]);
		expect(outcomes).toEqual([{ status: 'done', note: 'Filtered: worth 42 %, threshold 50 %' }]);
		expect(row(id!).gate).toBe('filtered');
	});

	it('judges each user with their own interests and threshold', async () => {
		const [id] = feed([ARTICLE], { users: [alice, bob] });
		updateGateSettings(db, bob, { threshold: 0.6 });
		const decide = vi.fn(() => Promise.resolve(jevAnswer(0.5)));
		await gateStage().run(context({ decide }), [unit(id!, alice), unit(id!, bob)]);
		expect(row(id!, alice).gate).toBe('passed');
		expect(row(id!, bob).gate).toBe('filtered');
	});
});

describe('gate settings', () => {
	it('defaults to the spike’s threshold and the user’s tags as interests', () => {
		feed([ARTICLE], { tags: ['Tech', 'Japan'] });
		expect(gateSettings(db, alice)).toEqual({ interests: '', threshold: 0.35 });
		expect(readerInterests(db, alice)).toEqual(['Japan', 'Tech']);
	});

	it('parses interests by line and comma, without duplicates', () => {
		expect(parseInterests(' Svelte \n\njapan, Japan ,  Type   design ')).toEqual([
			'Svelte',
			'japan',
			'Type design'
		]);
	});

	it('sorts the interests by line, ignoring case, and drops blank lines', () => {
		expect(
			updateGateSettings(db, alice, { interests: 'Svelte\n\n  blender \nArt, Design\nAI' })
				.interests
		).toBe('AI\nArt, Design\nblender\nSvelte');
	});

	it('keeps other preferences and ignores thresholds out of range', () => {
		updateGateSettings(db, alice, { interests: 'Svelte', threshold: 0.5 });
		expect(updateGateSettings(db, alice, { threshold: 2 })).toEqual({
			interests: 'Svelte',
			threshold: 0.5
		});
	});

	it('applies a new threshold to the items jev already judged, without a call', async () => {
		const [low, mid, teaser] = feed([ARTICLE, ARTICLE, 'Teaser']);
		const worths = new Map([
			[low, 0.2],
			[mid, 0.45]
		]);
		await gateStage().run(
			context({ decide: (u) => Promise.resolve(jevAnswer(worths.get(u.itemId)!)) }),
			[unit(low!), unit(mid!), unit(teaser!)]
		);
		expect([row(low!).gate, row(mid!).gate, row(teaser!).gate]).toEqual([
			'filtered',
			'passed',
			'filtered'
		]);

		updateGateSettings(db, alice, { threshold: 0.5 });
		expect([row(low!).gate, row(mid!).gate, row(teaser!).gate]).toEqual([
			'filtered',
			'filtered',
			'filtered'
		]);
		updateGateSettings(db, alice, { threshold: 0.1 });
		// The rule for empty items doesn't depend on the threshold.
		expect([row(low!).gate, row(mid!).gate, row(teaser!).gate]).toEqual([
			'passed',
			'passed',
			'filtered'
		]);
	});
});

describe('the stream and the gate', () => {
	async function gated() {
		const [kept, filtered, unjudged] = feed([ARTICLE, ARTICLE, ARTICLE]);
		await gateStage().run(
			context({
				decide: (u) => Promise.resolve(jevAnswer(u.itemId === filtered ? 0.1 : 0.9))
			}),
			[unit(kept!), unit(filtered!)]
		);
		return { kept: kept!, filtered: filtered!, unjudged: unjudged! };
	}

	it('leaves filtered items out of the stream and its counts, and lists them in Filtered', async () => {
		const { kept, filtered, unjudged } = await gated();
		expect(stream(db, alice).map((i) => i.itemId)).toEqual([unjudged, kept]);
		expect(unreadCount(db, alice)).toBe(2);
		expect(arrivedSince(db, alice, new Date(0))).toBe(2);
		expect(filteredCount(db, alice)).toBe(1);

		const [entry] = stream(db, alice, { filteredOnly: true });
		expect(entry).toMatchObject({
			itemId: filtered,
			gate: 'filtered',
			gateReason: 'worth',
			worth: 0.1,
			alwaysShow: false
		});
	});

	it('shows filtered items again at once when their source is marked “always show”', async () => {
		const { filtered } = await gated();
		const sub = db.select().from(subscriptions).where(eq(subscriptions.userId, alice)).get()!;
		updateSubscription(db, alice, sub.id, { alwaysShow: true });
		expect(stream(db, alice).map((i) => i.itemId)).toContain(filtered);
		expect(stream(db, alice, { filteredOnly: true })).toEqual([]);
		expect(filteredCount(db, alice)).toBe(0);
	});

	it('doesn’t mark filtered items read with “mark all as read”', async () => {
		const { filtered } = await gated();
		const [newest] = stream(db, alice);
		expect(markAllRead(db, alice, newest!)).toBe(2);
		expect(row(filtered).readAt).toBeNull();
	});

	it('keeps filtered items findable in search', async () => {
		const { filtered } = await gated();
		const results = searchItems(db, alice, { query: 'item', limit: 10 });
		expect(results.map((r) => r.itemId)).toContain(filtered);
		expect(results.find((r) => r.itemId === filtered)).toMatchObject({ gate: 'filtered' });
	});
});

describe('gate stage with the user’s checks (SI-567)', () => {
	const make = () => ({
		politics: createCheck(db, alice, {
			name: 'Politics',
			icon: 'scale',
			type: 'scale',
			question: 'Is this article politically left- or right-leaning?',
			low: 'Left',
			high: 'Right',
			levels: 5
		}),
		sponsored: createCheck(db, alice, {
			name: 'Sponsored',
			icon: 'badge-dollar-sign',
			type: 'yesno',
			question: 'Is this a sponsored post or an ad?'
		}),
		camp: createCheck(db, alice, {
			name: 'Camp',
			icon: 'users',
			type: 'choice',
			question: 'Which camp?',
			options: ['Optimists', 'Skeptics']
		})
	});

	it('asks them in the same jev call, after the four fixed questions, and stores the answers', async () => {
		const { politics, sponsored, camp } = make();
		const [id] = feed([ARTICLE]);
		const base = jevAnswer(0.9);
		const decide = vi.fn<StageAi['decide']>(() =>
			Promise.resolve({
				...base,
				answers: {
					...base.answers,
					check_1_applies: { type: 'noul', noul: 0.8 },
					check_1: { type: 'score', score: 1 },
					check_2: { type: 'noul', noul: 0.12 },
					check_3_applies: { type: 'noul', noul: 0.3 },
					check_3: {
						type: 'choice',
						choice: 'o2',
						probabilities: { o1: 0.4, o2: 0.6 }
					}
				}
			})
		);
		const outcomes = await gateStage().run(context({ decide }), [unit(id!)]);
		expect(decide).toHaveBeenCalledOnce();
		const questions = decide.mock.calls[0]![1].questions;
		expect(Object.keys(questions)).toEqual([
			'worth',
			'hype',
			'facts',
			'signal',
			'check_1_applies',
			'check_1',
			'check_2',
			'check_3_applies',
			'check_3'
		]);
		expect(questions.check_1).toMatchObject({
			type: 'score',
			criteria: [
				'Clearly “Left”',
				'Mostly “Left”',
				'Balanced between “Left” and “Right”',
				'Mostly “Right”',
				'Clearly “Right”'
			]
		});
		expect(questions.check_2).toMatchObject({
			type: 'noul',
			criteria: { true: 'Yes', false: 'No' }
		});
		expect(questions.check_3).toMatchObject({
			type: 'choice',
			criteria: { o1: 'Optimists', o2: 'Skeptics' }
		});
		expect(outcomes[0]).toMatchObject({ status: 'done', note: expect.stringMatching(/3 checks$/) });
		expect(checkAnswersFor(db, alice, [id!]).get(id!)).toEqual([
			{ checkId: politics.id, applies: 0.8, value: 0.25, choice: null },
			{ checkId: sponsored.id, applies: null, value: 0.12, choice: null },
			{ checkId: camp.id, applies: 0.3, value: 0.6, choice: 1 }
		]);
	});

	it('asks only the checks that are turned on, and nothing extra without any', async () => {
		const { politics, camp } = make();
		updateCheck(db, alice, politics.id, { enabled: false });
		updateCheck(db, alice, camp.id, { enabled: false });
		const [id] = feed([ARTICLE]);
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(jevAnswer(0.9)));
		await gateStage().run(context({ decide }), [unit(id!)]);
		expect(Object.keys(decide.mock.calls[0]![1].questions)).toEqual([
			'worth',
			'hype',
			'facts',
			'signal',
			'check_1'
		]);
		// jev didn't answer it: nothing is stored, and the gate still works.
		expect(checkAnswersFor(db, alice, [id!]).size).toBe(0);
		expect(row(id!).gate).toBe('passed');
	});

	it('asks the fallback the same checks when jev fails', async () => {
		const { politics, sponsored, camp } = make();
		const [id] = feed([ARTICLE]);
		const chat = vi.fn<StageAi['chat']>(() =>
			Promise.resolve({
				id: 'gen-luna',
				model: FALLBACK_MODEL,
				content: JSON.stringify({
					worth: true,
					hype: 0,
					facts: 2,
					signal: 2,
					check_1_applies: true,
					check_1: 4,
					check_2: false,
					check_3_applies: false,
					check_3: 'o1'
				}),
				usage: { tokensIn: 900, tokensOut: 40, costUsd: 0.0001 }
			})
		);
		await gateStage({ log: silent }).run(
			context({ decide: () => Promise.reject(new OpenRouterError(503, 'jev is down')), chat }),
			[unit(id!)]
		);
		const request = chat.mock.calls[0]![1] as unknown as {
			response_format: { json_schema: { schema: { required: string[]; properties: object } } };
		};
		expect(request.response_format.json_schema.schema.required).toEqual([
			'worth',
			'hype',
			'facts',
			'signal',
			'check_1_applies',
			'check_1',
			'check_2',
			'check_3_applies',
			'check_3'
		]);
		expect(request.response_format.json_schema.schema.properties).toMatchObject({
			check_1: { type: 'integer', minimum: 0, maximum: 4 },
			check_3: { type: 'string', enum: ['o1', 'o2'] }
		});
		expect(checkAnswersFor(db, alice, [id!]).get(id!)).toEqual([
			{ checkId: politics.id, applies: 1, value: 1, choice: null },
			{ checkId: sponsored.id, applies: null, value: 0, choice: null },
			{ checkId: camp.id, applies: 0, value: 1, choice: 0 }
		]);
	});

	it('also answers them for an “always show” item', async () => {
		const { sponsored } = make();
		const [id] = feed([ARTICLE]);
		updateSubscription(
			db,
			alice,
			db.select({ id: subscriptions.id }).from(subscriptions).get()!.id,
			{ alwaysShow: true }
		);
		const base = jevAnswer(0.1);
		await gateStage().run(
			context({
				decide: () =>
					Promise.resolve({
						...base,
						answers: { ...base.answers, check_2: { type: 'noul', noul: 0.9 } }
					})
			}),
			[unit(id!)]
		);
		expect(checkAnswersFor(db, alice, [id!]).get(id!)).toEqual([
			{ checkId: sponsored.id, applies: null, value: 0.9, choice: null }
		]);
	});

	it('doesn’t store an answer for a check whose question changed during the call', async () => {
		const { sponsored } = make();
		const [id] = feed([ARTICLE]);
		const base = jevAnswer(0.9);
		await gateStage().run(
			context({
				decide: () => {
					updateCheck(db, alice, sponsored.id, { question: 'Is this an ad?' });
					return Promise.resolve({
						...base,
						answers: { ...base.answers, check_2: { type: 'noul', noul: 0.9 } }
					});
				}
			}),
			[unit(id!)]
		);
		expect(checkAnswersFor(db, alice, [id!]).size).toBe(0);
	});

	it('keeps Bob’s items free of Alice’s checks', async () => {
		make();
		const [id] = feed([ARTICLE], { users: [alice, bob] });
		const decide = vi.fn<StageAi['decide']>(() => Promise.resolve(jevAnswer(0.9)));
		await gateStage().run(context({ decide }), [unit(id!, bob)]);
		expect(Object.keys(decide.mock.calls[0]![1].questions)).toEqual([
			'worth',
			'hype',
			'facts',
			'signal'
		]);
	});
});
