// Trying a check on recent items before it's saved (SI-567): wording decides the result, so the
// settings show what jev answers for the user's newest items. docs/checks.md
import { and, desc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AiClient } from '../ai/openrouter.ts';
import type { Db } from '../db/client.ts';
import { aiCalls, userItems } from '../db/schema.ts';
import { checkQuestions, checksFromJev, triageDecision } from '../pipeline/stages/triage.ts';
import {
	CheckError,
	listChecks,
	normalizeCheck,
	scaleLevels,
	type CheckAnswer,
	type CheckIcon,
	type CheckColors,
	type CheckInput,
	type CheckSpec
} from './checks.ts';
import { GATE_TEXT_CHARS, MIN_GATE_TEXT_CHARS, gateItem, readerInterests } from './gate.ts';
import { tasteExamples } from './taste.ts';

/** The ledger's stage for previews: Settings → Costs lists them under it. */
export const CHECK_PREVIEW_STAGE = 'check_preview';
/** Items a preview asks jev about. */
export const CHECK_PREVIEW_ITEMS = 10;
/** Previews per user in 24 hours. One costs about $0.0006. */
export const CHECK_PREVIEW_DAILY_CAP = 50;
const CONCURRENCY = 4;
const DAY_MS = 86_400_000;

export interface CheckPreviewItem {
	itemId: string;
	title: string;
	sourceTitle: string;
	publishedAt: Date;
	/** Null when jev gave no answer for it. */
	answer: CheckAnswer | null;
}

export interface CheckPreview {
	/** The draft as it would be saved, with the id `preview`. */
	check: CheckSpec & {
		name: string;
		icon: CheckIcon;
		colors: CheckColors;
		scaleLabels: string[] | null;
	};
	items: CheckPreviewItem[];
	/** What the preview cost, in US dollars. */
	costUsd: number;
	model: string | null;
}

/** Previews in the last 24 hours, from the ledger: one row per item asked. */
function previewsToday(db: Db, userId: string, now: Date): number {
	const row = db
		.select({ calls: sql<number>`count(*)` })
		.from(aiCalls)
		.where(
			and(
				eq(aiCalls.userId, userId),
				eq(aiCalls.stage, CHECK_PREVIEW_STAGE),
				gte(aiCalls.createdAt, new Date(now.getTime() - DAY_MS))
			)
		)
		.get();
	return Math.ceil((row?.calls ?? 0) / CHECK_PREVIEW_ITEMS);
}

/** The user's newest items the gate let through, with enough text to judge. */
function recentItems(db: Db, userId: string) {
	const rows = db
		.select({ itemId: userItems.itemId })
		.from(userItems)
		.where(
			and(eq(userItems.userId, userId), eq(userItems.gate, 'passed'), isNull(userItems.mutedBy))
		)
		.orderBy(desc(userItems.publishedAt))
		.limit(CHECK_PREVIEW_ITEMS * 3)
		.all();
	return rows
		.flatMap(({ itemId }) => {
			const item = gateItem(db, userId, itemId);
			return item && item.text.length >= MIN_GATE_TEXT_CHARS ? [{ itemId, item }] : [];
		})
		.slice(0, CHECK_PREVIEW_ITEMS);
}

/**
 * Asks jev a draft check about the user's newest items, the way the gate will ask it (the same
 * state, with only this check's questions), and stores nothing but the cost. Paid by the user
 * within their budget (BudgetExceededError otherwise). CheckError('invalid') for a draft that
 * can't be asked, ('too_many') after CHECK_PREVIEW_DAILY_CAP previews in 24 hours.
 */
export async function previewCheck(
	db: Db,
	ai: AiClient,
	userId: string,
	input: CheckInput,
	now: () => Date = () => new Date()
): Promise<CheckPreview> {
	const draft = { id: 'preview', ...normalizeCheck(input) };
	if (previewsToday(db, userId, now()) >= CHECK_PREVIEW_DAILY_CAP)
		throw new CheckError(
			'too_many',
			`That’s ${CHECK_PREVIEW_DAILY_CAP} previews in 24 hours. Try again later.`
		);
	const list = recentItems(db, userId);
	const interests = readerInterests(db, userId);
	const taste = tasteExamples(db, userId, now());
	const results: CheckPreviewItem[] = new Array(list.length);
	let costUsd = 0;
	let model: string | null = null;
	let next = 0;
	let failure: unknown;
	const worker = async () => {
		while (next < list.length && !failure) {
			const index = next++;
			const { itemId, item } = list[index]!;
			const request = triageDecision({
				title: item.title,
				source: item.sourceTitle,
				publishedAt: item.publishedAt,
				excerpt: item.text.slice(0, GATE_TEXT_CHARS),
				interests,
				tasteExamples: taste
			});
			let answer: CheckAnswer | null = null;
			try {
				const decision = await ai.decide(
					{ ...request, questions: checkQuestions([draft]) },
					{ userIds: [userId], stage: CHECK_PREVIEW_STAGE, itemId }
				);
				costUsd += decision.usage.costUsd;
				model = decision.model;
				const [result] = checksFromJev([draft], decision.answers);
				if (result) {
					const { asked, checkId, ...rest } = result;
					void asked;
					void checkId;
					answer = { checkId: draft.id, ...rest };
				}
			} catch (error) {
				failure = error;
				return;
			}
			results[index] = {
				itemId,
				title: item.title,
				sourceTitle: item.sourceTitle,
				publishedAt: item.publishedAt,
				answer
			};
		}
	};
	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
	if (failure) throw failure;
	const { enabled, ...shown } = draft;
	void enabled;
	return {
		check: { ...shown, scaleLabels: draft.type === 'scale' ? scaleLevels(draft) : null },
		items: results,
		costUsd,
		model
	};
}

/** jev's price per input token when the ledger has no jev calls yet (docs/costs.md). */
export const JEV_USD_PER_TOKEN = 0.042 / 1_000_000;
/** Characters per token, roughly, for English question text. */
const CHARS_PER_TOKEN = 4;
const ESTIMATE_DAYS = 30;

export interface CheckCost {
	checkId: string;
	/** The tokens the check adds to every item's jev call. */
	tokensPerItem: number;
	/** At the user's recent pace: what the check adds per month. */
	usdPerMonth: number;
}

export interface CheckCosts {
	/** Items the gate judged per day, over the last 30 days. */
	itemsPerDay: number;
	usdPerToken: number;
	checks: CheckCost[];
}

/**
 * What each check adds to the gate's cost (SI-567): an estimate, since the checks ride in the
 * gate's call and the ledger records the call as a whole. jev bills input tokens only, so a check
 * costs the tokens of its own questions, at the price the user's gate calls paid per token, times
 * the items the gate judged per day.
 */
export function checkCosts(db: Db, userId: string, now: Date): CheckCosts {
	const since = new Date(now.getTime() - ESTIMATE_DAYS * DAY_MS);
	const row = db
		.select({
			items: sql<number>`count(distinct ${aiCalls.itemId})`,
			tokens: sql<number>`coalesce(sum(${aiCalls.tokensIn}), 0)`,
			cost: sql<number>`coalesce(sum(${aiCalls.costUsd}), 0)`,
			first: sql<number | null>`min(${aiCalls.createdAt})`
		})
		.from(aiCalls)
		.where(
			and(
				eq(aiCalls.userId, userId),
				eq(aiCalls.stage, 'gate'),
				eq(aiCalls.kind, 'jev'),
				isNotNull(aiCalls.itemId),
				gte(aiCalls.createdAt, since)
			)
		)
		.get();
	// A ledger without costs (OpenRouter sent none) would read as free: use the list price then.
	const usdPerToken =
		row && row.tokens > 0 && row.cost > 0 ? row.cost / row.tokens : JEV_USD_PER_TOKEN;
	const days = row?.first
		? Math.max(1, Math.min(ESTIMATE_DAYS, (now.getTime() - row.first) / DAY_MS))
		: 1;
	const itemsPerDay = (row?.items ?? 0) / days;
	return {
		itemsPerDay,
		usdPerToken,
		checks: listChecks(db, userId).map((check) => {
			const tokensPerItem = Math.ceil(
				JSON.stringify(checkQuestions([check])).length / CHARS_PER_TOKEN
			);
			return {
				checkId: check.id,
				tokensPerItem,
				usdPerMonth: check.enabled ? tokensPerItem * usdPerToken * itemsPerDay * 30 : 0
			};
		})
	};
}
