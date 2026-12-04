import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, keywords, subscriptions, tasteChanges, userItems } from '../db/schema.ts';
import { addItems, updateItemState } from './items.ts';
import { assignKeywords } from './keywords.ts';
import { subscribe } from './sources.ts';
import {
	agreementByWeek,
	decideTasteChange,
	nextSourceStep,
	planChanges,
	runDueTasteReviews,
	runTasteReview,
	tasteExamples,
	tasteOverview,
	TasteChangeError
} from './taste.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR);

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
});

let feeds = 0;
/** A source alice follows with `count` items, each with `keywordNames`. */
function source(count: number, keywordNames: string[] = [], title = `Feed ${feeds + 1}`) {
	const n = ++feeds;
	const { source: s } = subscribe(db, alice, {
		type: 'rss',
		url: `https://taste${n}.test/feed`,
		title
	});
	addItems(
		db,
		s.id,
		Array.from({ length: count }, (_, i) => ({
			guid: `s${n}-${i}`,
			title: `${title} item ${i}`,
			publishedAt: at(100 + i)
		}))
	);
	const ids = db
		.select({ id: items.id })
		.from(items)
		.where(eq(items.sourceId, s.id))
		.orderBy(items.guid)
		.all()
		.map((row) => row.id);
	for (const id of ids) assignKeywords(db, alice, id, keywordNames, at(100));
	const subscription = db
		.select()
		.from(subscriptions)
		.where(and(eq(subscriptions.sourceId, s.id), eq(subscriptions.userId, alice)))
		.get()!;
	return { ids, subscriptionId: subscription.id };
}

const vote = (id: string, value: -1 | 1, hoursAgo = 1, reason?: 'topic' | 'source' | 'clickbait') =>
	updateItemState(db, alice, id, { vote: value, voteReason: reason ?? null }, at(hoursAgo));
const keywordWeight = (name: string) =>
	db.select().from(keywords).where(eq(keywords.name, name)).get()!.weight;
const sourceWeight = (id: string) =>
	db.select().from(subscriptions).where(eq(subscriptions.id, id)).get()!.weight;

describe('taste examples', () => {
	it('takes recent likes and dislikes, one per source, alternating', () => {
		const a = source(3, [], 'Alpha');
		const b = source(2, [], 'Beta');
		const c = source(1, [], 'Gamma');
		vote(a.ids[0]!, 1, 3);
		vote(a.ids[1]!, 1, 2); // same source as the one above: left out
		vote(b.ids[0]!, -1, 1, 'clickbait');
		updateItemState(db, alice, c.ids[0]!, { labels: ['signal', 'facts'] }, at(4));
		updateItemState(db, alice, b.ids[1]!, { labels: ['facts'] }, at(1)); // no verdict
		// Too old to count.
		vote(a.ids[2]!, -1, 24 * 100);

		expect(tasteExamples(db, alice, NOW)).toEqual([
			{ title: 'Alpha item 1', source: 'Alpha', verdict: 'liked' },
			{ title: 'Beta item 0', source: 'Beta', verdict: 'disliked', why: 'clickbait' },
			{ title: 'Gamma item 0', source: 'Gamma', verdict: 'liked', why: 'Signal, Facts' }
		]);
	});
});

describe('planning changes', () => {
	it('nudges a keyword by 5 a vote, at most 10, and proposes 30 more from 4 votes', () => {
		const base = { kind: 'keyword' as const, id: 'k', name: 'Svelte', weight: 20 };
		expect(planChanges({ ...base, net: 1 })).toEqual([
			expect.objectContaining({ fromWeight: 20, toWeight: 25, status: 'applied', votes: 1 })
		]);
		expect(planChanges({ ...base, net: -5 })).toEqual([
			expect.objectContaining({ fromWeight: 20, toWeight: 10, status: 'applied' }),
			expect.objectContaining({ fromWeight: 10, toWeight: -20, status: 'proposed' })
		]);
		expect(planChanges({ ...base, weight: 100, net: 3 })).toEqual([]);
		expect(planChanges({ ...base, net: 0 })).toEqual([]);
	});

	it('nudges a source by 0.1 from two votes, and proposes the next step from 4', () => {
		const base = { kind: 'source' as const, id: 's', name: 'Feed', weight: 1 };
		expect(planChanges({ ...base, net: 1 })).toEqual([]);
		expect(planChanges({ ...base, net: -2 })).toEqual([
			expect.objectContaining({ fromWeight: 1, toWeight: 0.9, status: 'applied' })
		]);
		expect(planChanges({ ...base, net: 4 })).toEqual([
			expect.objectContaining({ fromWeight: 1, toWeight: 1.1, status: 'applied' }),
			expect.objectContaining({ fromWeight: 1.1, toWeight: 1.5, status: 'proposed' })
		]);
		expect(nextSourceStep(0.9, -1)).toBe(0.5);
		expect(nextSourceStep(2, 1)).toBe(2);
	});
});

describe('taste reviews', () => {
	it('nudges keywords and sources from votes, logs every change, and proposes larger ones', () => {
		const svelte = source(5, ['Svelte'], 'Svelte blog');
		const crypto = source(2, ['Crypto'], 'Coin news');
		for (const id of svelte.ids.slice(0, 4)) vote(id, 1, 2);
		vote(crypto.ids[0]!, -1, 2, 'topic');
		vote(crypto.ids[1]!, -1, 2, 'source');
		updateItemState(db, alice, svelte.ids[4]!, { labels: ['signal'] }, at(2));

		const review = runTasteReview(db, alice, { now: NOW })!;
		expect(review).toMatchObject({ votes: 6, labels: 1 });
		expect(keywordWeight('Svelte')).toBe(10);
		expect(keywordWeight('Crypto')).toBe(-5);
		expect(sourceWeight(svelte.subscriptionId)).toBe(1.1);
		expect(sourceWeight(crypto.subscriptionId)).toBe(0.9);
		expect(review.summary).toContain('6 votes and 1 label since');
		expect(review.summary).toContain('Svelte 0 → +10');
		expect(review.summary).toContain('Proposed: Svelte +10 → +40, Svelte blog 1.1 → 1.5.');

		const overview = tasteOverview(db, alice, NOW);
		expect(overview.reviews).toHaveLength(1);
		expect(overview.proposals.map((c) => c.text)).toEqual([
			'Svelte +10 → +40',
			'Svelte blog 1.1 → 1.5'
		]);
		expect(overview.changes.map((c) => c.status)).toEqual([
			'applied',
			'applied',
			'applied',
			'applied'
		]);
	});

	it('runs at most once a day, and only on new feedback', () => {
		const s = source(2, ['Svelte']);
		expect(runTasteReview(db, alice, { now: NOW })).toBeNull();
		vote(s.ids[0]!, 1, 1);
		expect(runTasteReview(db, alice, { now: NOW })).not.toBeNull();
		// An hour after the first review.
		vote(s.ids[1]!, 1, -1);
		const later = new Date(NOW.getTime() + 2 * HOUR);
		expect(runTasteReview(db, alice, { now: later })).toBeNull();
		// The vote isn't lost: the next review counts it.
		const tomorrow = new Date(NOW.getTime() + 25 * HOUR);
		expect(runTasteReview(db, alice, { now: tomorrow })).toMatchObject({ votes: 1 });
		expect(runDueTasteReviews(db, new Date(NOW.getTime() + 50 * HOUR))).toBe(0);
	});

	it('undoes an applied change, applies or dismisses a proposal', () => {
		const s = source(5, ['Svelte']);
		for (const id of s.ids) vote(id, 1, 2);
		runTasteReview(db, alice, { now: NOW });
		const overview = tasteOverview(db, alice, NOW);
		const nudge = overview.changes.find((c) => c.kind === 'keyword')!;
		const proposal = overview.proposals.find((c) => c.kind === 'keyword')!;
		expect(keywordWeight('Svelte')).toBe(10);

		// The user moved the weight meanwhile; applying starts from there.
		db.update(keywords).set({ weight: 15 }).where(eq(keywords.name, 'Svelte')).run();
		expect(decideTasteChange(db, alice, proposal.id, 'apply', NOW)).toMatchObject({
			status: 'applied',
			fromWeight: 15,
			toWeight: 40
		});
		expect(keywordWeight('Svelte')).toBe(40);
		decideTasteChange(db, alice, proposal.id, 'undo', NOW);
		expect(keywordWeight('Svelte')).toBe(15);

		decideTasteChange(db, alice, nudge.id, 'undo', NOW);
		expect(keywordWeight('Svelte')).toBe(0);
		expect(() => decideTasteChange(db, alice, nudge.id, 'undo', NOW)).toThrow(TasteChangeError);

		const sourceProposal = overview.proposals.find((c) => c.kind === 'source')!;
		decideTasteChange(db, alice, sourceProposal.id, 'dismiss', NOW);
		expect(
			db.select().from(tasteChanges).where(eq(tasteChanges.id, sourceProposal.id)).get()!.status
		).toBe('dismissed');
		const bob = createUser(db, 'bob');
		expect(() => decideTasteChange(db, bob, nudge.id, 'undo', NOW)).toThrow('isn’t yours');
	});

	it('tracks the agreement rate per week', () => {
		const s = source(2);
		db.update(userItems)
			.set({ signal: 0.9, facts: 0.9, hype: 0.1 })
			.where(eq(userItems.userId, alice))
			.run();
		updateItemState(db, alice, s.ids[0]!, { labels: ['signal', 'facts'] }, at(24 * 8));
		updateItemState(db, alice, s.ids[1]!, { labels: ['hype'] }, at(1));
		const weeks = agreementByWeek(db, alice, NOW, 3);
		expect(weeks).toHaveLength(3);
		expect(weeks.map((w) => w.rate)).toEqual([null, 1, 0]);
		expect(weeks[2]!.start.getUTCDay()).toBe(1);
	});
});
