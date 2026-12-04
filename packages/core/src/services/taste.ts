// The feedback loop (SI-546): the app learns from the user's votes (SI-544) and labels (SI-545).
// - Taste examples: recent, varied items the user liked or disliked go to the gate's jev call
//   (`taste_examples`), so the gate and the scores lean their way.
// - Taste reviews: at most once a day, the votes since the last review nudge keyword and source
//   weights a little. Larger changes are proposed, never applied silently. Every change is
//   logged in taste_changes and can be undone.
// - The agreement rate between the AI and the labels, per week, shows whether it's working.
// docs/feedback.md
import { and, desc, eq, gt, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import {
	itemKeywords,
	items,
	keywords,
	sources,
	subscriptions,
	tasteChanges,
	tasteReviews,
	userItems,
	users,
	type ItemLabel,
	type TasteChangeKind,
	type TasteChangeStatus,
	type VoteReason
} from '../db/schema.ts';
import { MAX_KEYWORD_WEIGHT, MIN_KEYWORD_WEIGHT } from './keywords.ts';
import { labelAgreement, type Agreement } from './labels.ts';
import { MAX_WEIGHT, MIN_WEIGHT, validWeight } from './sources.ts';

const DAY = 86_400_000;

/** The database, or a transaction on it. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Conn = Db | Tx;

/** Examples the gate gets: at most this many liked and this many disliked. */
export const TASTE_EXAMPLES_PER_SIDE = 4;
/** Only feedback this recent makes an example: taste moves. */
export const TASTE_EXAMPLE_DAYS = 90;

/** A review runs at most this often per user. */
export const REVIEW_EVERY_MS = DAY;
/** The first review looks back this far. */
export const FIRST_REVIEW_DAYS = 30;

/** Per review, a keyword's weight moves by 5 per net vote, at most this far: a nudge. */
export const KEYWORD_STEP = 5;
export const MAX_KEYWORD_NUDGE = 10;
/** A source's weight moves by this much per review, after at least two net votes. */
export const SOURCE_NUDGE = 0.1;
/** From this many net votes on, a larger change is proposed as well. */
export const PROPOSE_AT = 4;
/** How far a proposal moves a keyword. Sources move to the next step of the scale. */
export const KEYWORD_PROPOSAL = 30;
/** The source weights the Sources page offers (SDK WEIGHT_STEPS). */
export const SOURCE_STEPS = [0.25, 0.5, 1, 1.5, 2] as const;

// ---------------------------------------------------------------------------------------------
// Taste examples for the gate

/** One item the user liked or disliked, as jev reads it in `taste_examples`. */
export type TasteExample = {
	title: string;
	source: string;
	verdict: 'liked' | 'disliked';
	/** Why, when the user said: their labels, or the reason of a downvote. */
	why?: string;
};

const REASON_TEXT: Record<VoteReason, string> = {
	topic: 'not my topic',
	source: 'bad source',
	clickbait: 'clickbait'
};

/**
 * Up to TASTE_EXAMPLES_PER_SIDE items the user liked and as many they disliked, from their votes
 * and labels of the last TASTE_EXAMPLE_DAYS: the most recent first, at most one per source, so a
 * single feed doesn't make the user's taste. Liked: an upvote, or labeled Signal without a
 * downvote. Disliked: a downvote, or labeled Hype without an upvote.
 */
export function tasteExamples(db: Db, userId: string, now: Date = new Date()): TasteExample[] {
	const since = new Date(now.getTime() - TASTE_EXAMPLE_DAYS * DAY);
	const rows = db
		.select({
			title: items.title,
			sourceId: items.sourceId,
			source: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
			vote: userItems.vote,
			voteReason: userItems.voteReason,
			labels: userItems.labels,
			at: sql<number>`max(coalesce(${userItems.votedAt}, 0), coalesce(${userItems.labeledAt}, 0))`
		})
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.leftJoin(
			subscriptions,
			and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
		)
		.where(
			and(
				eq(userItems.userId, userId),
				or(
					and(isNotNull(userItems.votedAt), gt(userItems.votedAt, since)),
					and(isNotNull(userItems.labeledAt), gt(userItems.labeledAt, since))
				)
			)
		)
		.orderBy(desc(sql`max(coalesce(${userItems.votedAt}, 0), coalesce(${userItems.labeledAt}, 0))`))
		.limit(200)
		.all();

	const picked: Record<TasteExample['verdict'], TasteExample[]> = { liked: [], disliked: [] };
	const sourcesUsed: Record<TasteExample['verdict'], Set<string>> = {
		liked: new Set(),
		disliked: new Set()
	};
	for (const row of rows) {
		const verdict = exampleVerdict(row.vote, row.labels);
		if (!verdict) continue;
		const list = picked[verdict];
		if (list.length >= TASTE_EXAMPLES_PER_SIDE || sourcesUsed[verdict].has(row.sourceId)) continue;
		sourcesUsed[verdict].add(row.sourceId);
		const why = [
			...row.labels.map((label) => label[0]!.toUpperCase() + label.slice(1)),
			...(row.vote === -1 && row.voteReason ? [REASON_TEXT[row.voteReason]] : [])
		].join(', ');
		list.push({ title: row.title, source: row.source, verdict, ...(why ? { why } : {}) });
	}
	// Alternating, so a cut list still has both sides.
	const examples: TasteExample[] = [];
	for (let i = 0; i < TASTE_EXAMPLES_PER_SIDE; i++) {
		if (picked.liked[i]) examples.push(picked.liked[i]!);
		if (picked.disliked[i]) examples.push(picked.disliked[i]!);
	}
	return examples;
}

function exampleVerdict(vote: number, labels: ItemLabel[]): TasteExample['verdict'] | null {
	if (vote === 1) return 'liked';
	if (vote === -1) return 'disliked';
	if (labels.includes('signal')) return 'liked';
	if (labels.includes('hype')) return 'disliked';
	return null;
}

// ---------------------------------------------------------------------------------------------
// Taste reviews

/** What one vote says about the item's keywords and its source. */
export function voteSignals(vote: -1 | 1, reason: VoteReason | null) {
	if (vote === 1) return { keywords: 1, source: 1 };
	switch (reason) {
		case 'topic':
			return { keywords: -1, source: 0 };
		case 'source':
			return { keywords: 0, source: -2 };
		case 'clickbait':
			// The title, not the topic: the source wrote it.
			return { keywords: 0, source: -1 };
		default:
			return { keywords: -1, source: -1 };
	}
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round2 = (value: number) => Math.round(value * 100) / 100;

/** The next source step above (or below) a weight. */
export function nextSourceStep(weight: number, direction: 1 | -1): number {
	const steps = direction > 0 ? SOURCE_STEPS : [...SOURCE_STEPS].reverse();
	return (
		steps.find((step) => (direction > 0 ? step > weight + 0.001 : step < weight - 0.001)) ?? weight
	);
}

interface Target {
	kind: TasteChangeKind;
	id: string;
	name: string;
	weight: number;
	net: number;
}

/** A change to log: applied now, or proposed. */
interface PlannedChange {
	kind: TasteChangeKind;
	targetId: string;
	name: string;
	fromWeight: number;
	toWeight: number;
	votes: number;
	status: Extract<TasteChangeStatus, 'applied' | 'proposed'>;
}

/** The changes a target's net votes lead to: a nudge, and from PROPOSE_AT on a proposal. */
export function planChanges(target: Target): PlannedChange[] {
	const { net } = target;
	const direction = Math.sign(net) as -1 | 0 | 1;
	if (!direction) return [];
	const base = {
		kind: target.kind,
		targetId: target.id,
		name: target.name,
		votes: net
	};
	const planned: PlannedChange[] = [];
	let after = target.weight;
	if (target.kind === 'keyword') {
		const nudge = clamp(net * KEYWORD_STEP, -MAX_KEYWORD_NUDGE, MAX_KEYWORD_NUDGE);
		after = clamp(target.weight + nudge, MIN_KEYWORD_WEIGHT, MAX_KEYWORD_WEIGHT);
		if (after !== target.weight)
			planned.push({ ...base, fromWeight: target.weight, toWeight: after, status: 'applied' });
		if (Math.abs(net) >= PROPOSE_AT) {
			const proposed = clamp(
				after + direction * KEYWORD_PROPOSAL,
				MIN_KEYWORD_WEIGHT,
				MAX_KEYWORD_WEIGHT
			);
			if (proposed !== after)
				planned.push({ ...base, fromWeight: after, toWeight: proposed, status: 'proposed' });
		}
	} else {
		if (Math.abs(net) >= 2) {
			after = round2(clamp(target.weight + direction * SOURCE_NUDGE, MIN_WEIGHT, MAX_WEIGHT));
			if (after !== target.weight)
				planned.push({ ...base, fromWeight: target.weight, toWeight: after, status: 'applied' });
		}
		if (Math.abs(net) >= PROPOSE_AT) {
			const proposed = nextSourceStep(after, direction);
			if (proposed !== after)
				planned.push({ ...base, fromWeight: after, toWeight: proposed, status: 'proposed' });
		}
	}
	return planned;
}

/** The votes of a period, with their items' keywords and the user's subscription. */
function votesBetween(db: Conn, userId: string, since: Date, until: Date) {
	return db
		.select({
			itemId: userItems.itemId,
			vote: userItems.vote,
			reason: userItems.voteReason,
			subscriptionId: subscriptions.id,
			sourceName: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
			sourceWeight: subscriptions.weight
		})
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.leftJoin(
			subscriptions,
			and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
		)
		.where(
			and(
				eq(userItems.userId, userId),
				isNotNull(userItems.votedAt),
				gt(userItems.votedAt, since),
				lte(userItems.votedAt, until),
				sql`${userItems.vote} <> 0`
			)
		)
		.all();
}

export interface TasteReviewView {
	id: string;
	since: Date;
	until: Date;
	votes: number;
	labels: number;
	agreement: number | null;
	summary: string;
	createdAt: Date;
}

export interface RunReviewOptions {
	now?: Date;
	/** Run even when the last review is less than REVIEW_EVERY_MS old ("Review now"). */
	force?: boolean;
}

/**
 * Reviews the user's feedback since their last review: nudges keyword and source weights, logs
 * every change, proposes larger ones, and stores a summary. Returns the review, or null when it
 * isn't time yet or there's nothing new. One IMMEDIATE transaction, so two runs can't review the
 * same votes twice.
 */
export function runTasteReview(
	db: Db,
	userId: string,
	options: RunReviewOptions = {}
): TasteReviewView | null {
	const now = options.now ?? new Date();
	return db.transaction((tx) => {
		const last = tx
			.select({ until: tasteReviews.until })
			.from(tasteReviews)
			.where(eq(tasteReviews.userId, userId))
			.orderBy(desc(tasteReviews.until))
			.limit(1)
			.get();
		if (last && !options.force && now.getTime() - last.until.getTime() < REVIEW_EVERY_MS)
			return null;
		const since = last?.until ?? new Date(now.getTime() - FIRST_REVIEW_DAYS * DAY);
		if (since >= now) return null;

		const voted = votesBetween(tx, userId, since, now);
		const labeled =
			tx
				.select({ n: sql<number>`count(*)` })
				.from(userItems)
				.where(
					and(
						eq(userItems.userId, userId),
						isNotNull(userItems.labeledAt),
						gt(userItems.labeledAt, since),
						lte(userItems.labeledAt, now)
					)
				)
				.get()?.n ?? 0;
		// Nothing new to learn from: no review, also when forced.
		if (!voted.length && !labeled) return null;

		// Net votes per keyword and per followed source.
		const keywordNet = new Map<string, number>();
		const sourceTargets = new Map<string, Target>();
		const itemIds = voted.map((v) => v.itemId);
		const keywordRows = itemIds.length
			? tx
					.select({
						itemId: itemKeywords.itemId,
						id: keywords.id,
						name: keywords.name,
						weight: keywords.weight,
						paused: keywords.paused
					})
					.from(itemKeywords)
					.innerJoin(keywords, eq(keywords.id, itemKeywords.keywordId))
					.where(and(eq(itemKeywords.userId, userId), inArray(itemKeywords.itemId, itemIds)))
					.all()
			: [];
		const keywordInfo = new Map<string, { name: string; weight: number }>();
		for (const vote of voted) {
			const signals = voteSignals(vote.vote < 0 ? -1 : 1, vote.reason);
			if (signals.keywords) {
				for (const k of keywordRows) {
					if (k.itemId !== vote.itemId || k.paused) continue;
					keywordInfo.set(k.id, { name: k.name, weight: k.weight });
					keywordNet.set(k.id, (keywordNet.get(k.id) ?? 0) + signals.keywords);
				}
			}
			if (signals.source && vote.subscriptionId) {
				const target = sourceTargets.get(vote.subscriptionId) ?? {
					kind: 'source' as const,
					id: vote.subscriptionId,
					name: vote.sourceName,
					weight: vote.sourceWeight ?? 1,
					net: 0
				};
				target.net += signals.source;
				sourceTargets.set(vote.subscriptionId, target);
			}
		}
		const targets: Target[] = [
			...[...keywordNet].map(([id, net]) => ({
				kind: 'keyword' as const,
				id,
				name: keywordInfo.get(id)!.name,
				weight: keywordInfo.get(id)!.weight,
				net
			})),
			...sourceTargets.values()
		];
		const planned = targets
			.flatMap(planChanges)
			.sort((a, b) => Math.abs(b.votes) - Math.abs(a.votes) || a.name.localeCompare(b.name));

		const agreement = labelAgreement(tx, userId, {
			since: new Date(since.getTime() + 1),
			until: new Date(now.getTime() + 1)
		}).overall;
		const summary = reviewSummary(voted.length, labeled, planned, agreement, since);

		const review = tx
			.insert(tasteReviews)
			.values({
				userId,
				since,
				until: now,
				votes: voted.length,
				labels: labeled,
				agreement: agreement.rate,
				summary,
				createdAt: now
			})
			.returning()
			.get();
		for (const change of planned) {
			tx.insert(tasteChanges)
				.values({ ...change, userId, reviewId: review.id, createdAt: now })
				.run();
			if (change.status === 'applied') setWeight(tx, userId, change);
		}
		return review;
	}, IMMEDIATE);
}

/** Sets a keyword's or a subscription's weight, if it's still the user's. */
function setWeight(
	db: Conn,
	userId: string,
	change: { kind: TasteChangeKind; targetId: string; toWeight: number }
): boolean {
	if (change.kind === 'keyword') {
		const weight = Math.round(clamp(change.toWeight, MIN_KEYWORD_WEIGHT, MAX_KEYWORD_WEIGHT));
		return (
			db
				.update(keywords)
				.set({ weight })
				.where(and(eq(keywords.id, change.targetId), eq(keywords.userId, userId)))
				.run().changes > 0
		);
	}
	const weight = validWeight(change.toWeight);
	if (weight === undefined) return false;
	return (
		db
			.update(subscriptions)
			.set({ weight })
			.where(and(eq(subscriptions.id, change.targetId), eq(subscriptions.userId, userId)))
			.run().changes > 0
	);
}

const signed = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${-value}` : '0');

/** A change for people: "Svelte +10 (4 votes)", "The Verge 1 → 0.9". */
export function describeChange(change: {
	kind: TasteChangeKind;
	name: string;
	fromWeight: number;
	toWeight: number;
}): string {
	return change.kind === 'keyword'
		? `${change.name} ${signed(change.fromWeight)} → ${signed(change.toWeight)}`
		: `${change.name} ${change.fromWeight} → ${change.toWeight}`;
}

function reviewSummary(
	votes: number,
	labels: number,
	planned: PlannedChange[],
	agreement: Agreement,
	since: Date
): string {
	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	const day = since.toISOString().slice(0, 10);
	const parts = [`${plural(votes, 'vote')} and ${plural(labels, 'label')} since ${day}.`];
	const applied = planned.filter((c) => c.status === 'applied');
	const proposed = planned.filter((c) => c.status === 'proposed');
	parts.push(
		applied.length
			? `Adjusted: ${applied.map(describeChange).join(', ')}.`
			: 'No weight needed a nudge.'
	);
	if (proposed.length) parts.push(`Proposed: ${proposed.map(describeChange).join(', ')}.`);
	if (agreement.rate !== null)
		parts.push(
			`The AI agreed with ${Math.round(agreement.rate * 100)} % of your labels (${agreement.agree} of ${agreement.total}).`
		);
	return parts.join(' ');
}

/**
 * Runs the review for every user who has new feedback and whose last review is old enough. For
 * the scheduler's loop. Returns how many reviews were stored.
 */
export function runDueTasteReviews(db: Db, now: Date = new Date()): number {
	// Per user: each review reads the user's votes and labels by their own indexes
	// (user_items_voted_idx, user_items_labeled_idx), not a scan of everyone's items.
	let stored = 0;
	for (const { id } of db.select({ id: users.id }).from(users).all())
		if (runTasteReview(db, id, { now })) stored++;
	return stored;
}

// ---------------------------------------------------------------------------------------------
// Undo, apply, dismiss

export type TasteChangeAction = 'undo' | 'apply' | 'dismiss';

export class TasteChangeError extends Error {
	readonly code: 'not_found' | 'invalid';
	constructor(code: 'not_found' | 'invalid', message: string) {
		super(message);
		this.code = code;
	}
}

/**
 * Undo an applied change (the weight goes back to where it was), apply a proposal, or dismiss
 * one. Returns the change as it is now.
 */
export function decideTasteChange(
	db: Db,
	userId: string,
	changeId: string,
	action: TasteChangeAction,
	now: Date = new Date()
) {
	return db.transaction((tx) => {
		const change = tx
			.select()
			.from(tasteChanges)
			.where(and(eq(tasteChanges.id, changeId), eq(tasteChanges.userId, userId)))
			.get();
		if (!change) throw new TasteChangeError('not_found', 'That change isn’t yours.');
		const needs: TasteChangeStatus = action === 'undo' ? 'applied' : 'proposed';
		if (change.status !== needs)
			throw new TasteChangeError(
				'invalid',
				action === 'undo' ? 'Only an applied change can be undone.' : 'That’s no open proposal.'
			);
		let status: TasteChangeStatus;
		if (action === 'undo') {
			setWeight(tx, userId, { ...change, toWeight: change.fromWeight });
			status = 'undone';
		} else if (action === 'apply') {
			// From the weight as it is now, so undoing the proposal later goes back there.
			const fromWeight = currentWeight(tx, userId, change) ?? change.fromWeight;
			if (!setWeight(tx, userId, change))
				throw new TasteChangeError('not_found', 'The keyword or source is gone.');
			tx.update(tasteChanges).set({ fromWeight }).where(eq(tasteChanges.id, changeId)).run();
			status = 'applied';
		} else status = 'dismissed';
		return tx
			.update(tasteChanges)
			.set({ status, decidedAt: now })
			.where(eq(tasteChanges.id, changeId))
			.returning()
			.get();
	}, IMMEDIATE);
}

function currentWeight(
	db: Conn,
	userId: string,
	change: { kind: TasteChangeKind; targetId: string }
): number | undefined {
	if (change.kind === 'keyword')
		return db
			.select({ weight: keywords.weight })
			.from(keywords)
			.where(and(eq(keywords.id, change.targetId), eq(keywords.userId, userId)))
			.get()?.weight;
	return db
		.select({ weight: subscriptions.weight })
		.from(subscriptions)
		.where(and(eq(subscriptions.id, change.targetId), eq(subscriptions.userId, userId)))
		.get()?.weight;
}

// ---------------------------------------------------------------------------------------------
// Overview

/** The agreement of one week: labels given from `start` for 7 days. */
export interface WeekAgreement extends Agreement {
	start: Date;
}

/** The agreement rate per week, the oldest first, for the last `weeks` weeks (Monday to Sunday, UTC). */
export function agreementByWeek(
	db: Db,
	userId: string,
	now: Date = new Date(),
	weeks = 8
): WeekAgreement[] {
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
	return Array.from({ length: weeks }, (_, i) => {
		const start = new Date(monday - (weeks - 1 - i) * 7 * DAY);
		const until = new Date(start.getTime() + 7 * DAY);
		return { start, ...labelAgreement(db, userId, { since: start, until }).overall };
	});
}

/** Settings → Taste: reviews, the change log with open proposals, agreement per week. */
export function tasteOverview(db: Db, userId: string, now: Date = new Date()) {
	const reviews: TasteReviewView[] = db
		.select()
		.from(tasteReviews)
		.where(eq(tasteReviews.userId, userId))
		.orderBy(desc(tasteReviews.until))
		.limit(10)
		.all();
	const changes = db
		.select()
		.from(tasteChanges)
		.where(eq(tasteChanges.userId, userId))
		.orderBy(desc(tasteChanges.createdAt), tasteChanges.name)
		.limit(100)
		.all()
		.map((change) => ({ ...change, text: describeChange(change) }));
	return {
		reviews,
		proposals: changes.filter((c) => c.status === 'proposed'),
		changes: changes.filter((c) => c.status !== 'proposed'),
		agreementByWeek: agreementByWeek(db, userId, now),
		agreement: labelAgreement(db, userId)
	};
}
