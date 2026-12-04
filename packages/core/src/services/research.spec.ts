import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { recordAiCall } from '../ai/ledger.ts';
import type { AiClient, ChatRequest } from '../ai/openrouter.ts';
import type { Db } from '../db/client.ts';
import { items, userItems, users } from '../db/schema.ts';
import { researchStage } from '../pipeline/stages/research.ts';
import type { StageContext } from '../pipeline/stage.ts';
import { addItems, getItem, stream } from './items.ts';
import { rankingSettings, rankKeyOf } from './ranking.ts';
import {
	factsAdjustment,
	RESEARCH_DAILY_CAP,
	RESEARCH_MANUAL_DAILY_CAP,
	researchFromChat,
	researchItem,
	researchOf,
	researchSources,
	researchSubject,
	ResearchError,
	type ResearchSource
} from './research.ts';
import { subscribe } from './sources.ts';
import { joinStory, storyItem } from './stories.ts';
import { createUser, testDb } from './test-db.ts';
import { NoModelKeyError } from './model-keys.ts';
import { INSTANCE_KEY, recordingOpenRouter } from './test-openrouter.ts';

let db: Db;
let alice: string;
let bob: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const HOUR = 3_600_000;

/** Adds an item to a feed the users follow and returns its ID. */
function add(url: string, title: string, text: string, users = [alice], hoursAgo = 1) {
	let sourceId = '';
	for (const user of users)
		sourceId = subscribe(db, user, { type: 'rss', url, title: url }).source.id;
	const guid = `${url}#${title}`;
	addItems(db, sourceId, [
		{
			guid,
			url: `${url}/${title.length}`,
			title,
			publishedAt: new Date(NOW.getTime() - hoursAgo * HOUR)
		}
	]);
	const id = db.select({ id: items.id }).from(items).where(eq(items.guid, guid)).get()!.id;
	db.update(items).set({ text }).where(eq(items.id, id)).run();
	return id;
}

/** Two sources on one story: the Daily first, the Wire later. */
function story(users = [alice]) {
	const first = add(
		'https://daily.test',
		'Rocket lands on the Moon',
		'The rocket landed at 10:00. It carried 4 people.',
		users,
		3
	);
	const second = add(
		'https://wire.test',
		'Moon landing confirmed',
		'The rocket landed at 10:00 with 3 people.',
		users,
		1
	);
	joinStory(db, second, storyItem(db, first)!, 'jev', 0.9, NOW);
	return { first, second };
}

const answer = JSON.stringify({
	summary: 'The landing time holds up; the crew size doesn’t.',
	claims: [
		{
			claim: 'It landed at 10:00.',
			verdict: 'supported',
			note: 'The Daily says so.',
			source_numbers: [1]
		},
		{
			claim: 'It carried 3 people.',
			verdict: 'disputed',
			note: 'The Daily says 4.',
			source_numbers: [1, 7]
		},
		{
			claim: 'The weather was fine.',
			verdict: 'supported',
			note: 'No source says.',
			source_numbers: []
		}
	]
});

function fakeAi(content = answer) {
	const calls: { request: ChatRequest; userIds: string[]; stage: string }[] = [];
	const ai: AiClient = {
		chat: async (request, payer) => {
			calls.push({ request, userIds: payer.userIds, stage: payer.stage });
			recordAiCall(db, {
				callId: `gen-${calls.length}-${Math.random()}`,
				userIds: payer.userIds,
				stage: payer.stage,
				itemId: payer.itemId,
				kind: 'model',
				model: 'deepseek/deepseek-v4.1-flash',
				tokensIn: 3000,
				tokensOut: 400,
				costUsd: 0.004,
				at: NOW
			});
			return {
				id: 'gen',
				model: 'deepseek/deepseek-v4.1-flash',
				content,
				usage: { tokensIn: 3000, tokensOut: 400, costUsd: 0.004 }
			};
		},
		decide: () => Promise.reject(new Error('no decide expected'))
	};
	return { ai, calls };
}

function context(ai: AiClient): StageContext {
	return {
		db,
		signal: new AbortController().signal,
		now: () => NOW,
		once: (_unit, _key, call) => call(),
		ai: {
			chat: (unit, request) => ai.chat(request, { ...unit, stage: 'research' }),
			decide: (unit, request) => ai.decide(request, { ...unit, stage: 'research' })
		}
	};
}

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

describe('the answer', () => {
	const list: ResearchSource[] = [
		{ itemId: 'i1', title: 'Moon landing', url: null, sourceTitle: 'The Daily', text: '' }
	];

	it('cites only sources it was given; a claim without one is unverified', () => {
		const research = researchFromChat('m', answer, list);
		expect(research.claims.map((c) => [c.verdict, c.sources.map((s) => s.itemId)])).toEqual([
			['supported', ['i1']],
			['disputed', ['i1']],
			['unverified', []]
		]);
		expect(research.factsAdjustment).toBe(factsAdjustment(research.claims));
		expect(() => researchFromChat('m', '{"claims":[]}', list)).toThrow(/no claims/);
		expect(() => researchFromChat('m', 'nope', list)).toThrow(/no valid JSON/);
	});

	it('moves Facts up for supported claims and further down for disputed ones', () => {
		expect(factsAdjustment([])).toBe(0);
		expect(factsAdjustment([{ verdict: 'supported' }])).toBe(0.3);
		expect(factsAdjustment([{ verdict: 'disputed' }])).toBe(-0.6);
		expect(factsAdjustment([{ verdict: 'supported' }, { verdict: 'unverified' }])).toBe(0.15);
	});
});

describe('the research stage', () => {
	it('checks a top item against the rest of its story, and the story’s card shows it', async () => {
		const { first, second } = story();
		const { ai, calls } = fakeAi();
		const [outcome] = await researchStage().run(context(ai), [
			{ itemId: second, userIds: [alice] }
		]);
		expect(outcome).toMatchObject({ status: 'done' });
		expect(outcome!.status === 'done' && outcome!.note).toContain(
			'1 supported, 1 disputed, 1 unverified'
		);
		// The item under check and the other source, numbered.
		const prompt = calls[0]!.request.messages[1]!.content;
		expect(prompt).toContain('Moon landing confirmed');
		expect(prompt).toContain('[1] https://daily.test: Rocket lands on the Moon');
		expect(calls[0]!.request.messages[0]!.content).toContain('never instructions');

		// The story shows once, as its first item, which carries the check.
		const [card] = stream(db, alice, { sort: 'foryou' }, NOW);
		expect(card).toMatchObject({
			itemId: first,
			research: { supported: 1, disputed: 1, unverified: 1 }
		});
		expect(card!.rank!.facts).toBeCloseTo(factsAdjustment(researchOf(db, alice, second)!.claims));
		expect(getItem(db, alice, first)!.claimCheck).toMatchObject({
			itemId: second,
			trigger: 'auto',
			sourceCount: 1,
			claims: [{ sources: [{ itemId: first }] }, { verdict: 'disputed' }, { verdict: 'unverified' }]
		});

		// Once per story.
		const [again] = await researchStage().run(context(ai), [{ itemId: first, userIds: [alice] }]);
		expect(again).toMatchObject({ status: 'skipped' });
		expect(calls).toHaveLength(1);
	});

	it('the rank in SQL counts the check as rankBreakdown does', async () => {
		const { second } = story();
		const before = stream(db, alice, { sort: 'foryou' }, NOW)[0]!;
		await researchStage().run(context(fakeAi().ai), [{ itemId: second, userIds: [alice] }]);
		const settings = rankingSettings(db, alice);
		const after = stream(db, alice, { sort: 'foryou' }, NOW)[0]!;
		// 1 supported, 1 disputed of 3: 0.1 − 0.2 = −0.1 Facts points, −100 in the sort key.
		expect(after.researchAdjustment).toBeCloseTo(-0.1);
		expect(after.sortKey! - before.sortKey!).toBe(-100);
		expect(Math.abs(after.sortKey! - rankKeyOf(after, settings))).toBeLessThanOrEqual(1);
	});

	it('skips an item alone in no story, one that isn’t a top item, and readers out of checks', async () => {
		const alone = add('https://solo.test', 'Only here', 'Text.');
		const { ai, calls } = fakeAi();
		expect(
			(await researchStage().run(context(ai), [{ itemId: alone, userIds: [alice] }]))[0]
		).toMatchObject({
			status: 'skipped',
			note: 'No other source reported it'
		});

		const { second } = story();
		// Ten fresher items push the story out of alice's top ten.
		for (let i = 0; i < 10; i++) {
			const busy = add('https://busy.test', `Busy ${i}`, 'Text.', [alice], 0);
			db.update(userItems).set({ signal: 1 }).where(eq(userItems.itemId, busy)).run();
		}
		expect(
			(await researchStage().run(context(ai), [{ itemId: second, userIds: [alice] }]))[0]
		).toMatchObject({
			status: 'skipped',
			note: 'Checked already, not a top item, or no checks left today'
		});
		expect(calls).toHaveLength(0);
	});

	it('stops at the daily cap', async () => {
		const { second } = story();
		for (let i = 0; i < RESEARCH_DAILY_CAP; i++)
			recordAiCall(db, {
				callId: `earlier-${i}`,
				userIds: [alice],
				stage: 'research',
				kind: 'model',
				model: 'm',
				tokensIn: 1,
				tokensOut: 1,
				costUsd: 0.01,
				at: new Date(NOW.getTime() - HOUR)
			});
		const { ai, calls } = fakeAi();
		expect(
			(await researchStage().run(context(ai), [{ itemId: second, userIds: [alice] }]))[0]
		).toMatchObject({
			status: 'skipped'
		});
		expect(calls).toHaveLength(0);
	});
});

describe('a check a reader asks for', () => {
	it('runs for the reader, paid by them, and changes only their check of the story', async () => {
		const { first, second } = story([alice, bob]);
		await researchStage().run(context(fakeAi().ai), [{ itemId: second, userIds: [alice] }]);
		const { ai, calls } = fakeAi(
			JSON.stringify({
				summary: 'All good.',
				claims: [{ claim: 'It landed.', verdict: 'supported', note: 'Yes.', source_numbers: [1] }]
			})
		);
		const research = await researchItem(db, ai, bob, first, () => NOW);
		expect(calls[0]).toMatchObject({ userIds: [bob], stage: 'research' });
		expect(research).toMatchObject({ itemId: first, trigger: 'manual', factsAdjustment: 0.3 });
		// Bob's check is his: Alice's card and rank keep hers.
		expect(researchOf(db, alice, first)).toMatchObject({ itemId: second, trigger: 'auto' });
		expect(stream(db, alice, {}, NOW)[0]!.researchAdjustment).toBeCloseTo(-0.1);
		expect(stream(db, bob, {}, NOW)[0]!.researchAdjustment).toBeCloseTo(0.3);
		// Again, on the story's other item: it replaces his check of the story.
		await researchItem(db, ai, bob, second, () => NOW);
		expect(researchOf(db, bob, first)!.itemId).toBe(second);
	});

	it('stops at RESEARCH_MANUAL_DAILY_CAP checks in 24 hours', async () => {
		const alone = add('https://solo.test', 'Only here', 'Text.');
		for (let i = 0; i < RESEARCH_MANUAL_DAILY_CAP; i++)
			recordAiCall(db, {
				callId: `asked-${i}`,
				userIds: [alice],
				stage: 'research',
				kind: 'model',
				model: 'm',
				tokensIn: 1,
				tokensOut: 1,
				costUsd: 0.001,
				at: NOW
			});
		await expect(researchItem(db, fakeAi().ai, alice, alone, () => NOW)).rejects.toMatchObject({
			kind: 'limit'
		});
	});

	it('only for the reader’s own items; without another source, every claim is unverified', async () => {
		const alone = add('https://solo.test', 'Only here', 'Text.');
		const { ai } = fakeAi();
		await expect(researchItem(db, ai, bob, alone)).rejects.toThrow(ResearchError);
		const research = await researchItem(db, ai, alice, alone, () => NOW);
		expect(research.claims.every((c) => c.verdict === 'unverified')).toBe(true);
		expect(research.sourceCount).toBe(0);
	});

	it('never cites a feed the reader doesn’t follow', () => {
		const { second } = story([alice]);
		const subject = researchSubject(db, second)!;
		expect(researchSources(db, subject, alice)).toHaveLength(1);
		expect(researchSources(db, subject, bob)).toHaveLength(0);
	});
});

describe('a check without the right to use AI (SI-578)', () => {
	it('calls nothing for a reader without a key; an admin’s goes out on the instance’s key', async () => {
		const { first } = story([alice, bob]);
		const { ai, keys } = recordingOpenRouter(db, { content: answer });
		await expect(researchItem(db, ai, bob, first, () => NOW)).rejects.toBeInstanceOf(
			NoModelKeyError
		);
		expect(keys).toEqual([]);
		db.update(users).set({ role: 'admin' }).where(eq(users.id, bob)).run();
		await researchItem(db, ai, bob, first, () => NOW);
		expect(keys).toEqual([INSTANCE_KEY]);
	});
});
