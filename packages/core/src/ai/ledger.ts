// The cost ledger and the monthly AI budget (SI-534). Every paid call is recorded in ai_calls
// by the OpenRouter client, with the cost OpenRouter reports for it. docs/costs.md
import { and, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { aiCalls, userSettings, users, type AiCallKind } from '../db/schema.ts';
import { aiBudgetLimit, QuotaError } from '../services/quotas.ts';
import { safeTimeZone, startOfDay, startOfMonth, startOfNextMonth } from './calendar.ts';

/** The monthly budget of a user who hasn't set one, in US dollars. */
export const DEFAULT_MONTHLY_BUDGET_USD = 10;
/** The highest budget the settings accept, so a typo can't lift the cap by orders of magnitude. */
export const MAX_MONTHLY_BUDGET_USD = 1000;

const BUDGET_KEY = 'aiBudgetUsd';
const DAY_MS = 86_400_000;
/** The average daily spend for the forecast comes from this many days. */
const FORECAST_DAYS = 7;
/** Estimates use the cost per item over this many days. */
const ESTIMATE_DAYS = 30;

export interface AiCallRecord {
	/** The provider's generation ID. Recording the same ID again changes nothing. */
	callId: string;
	/** Who pays: the cost and tokens are split equally between them. */
	userIds: string[];
	stage: string;
	itemId?: string | null;
	kind: AiCallKind;
	model: string;
	tokensIn: number;
	tokensOut: number;
	costUsd: number;
	at: Date;
	/** Paid with the payers' own OpenRouter key (SI-564), not the instance's. */
	ownKey?: boolean;
}

/** Splits `total` into `n` integer shares that add up to it. */
function shares(total: number, n: number): number[] {
	const base = Math.floor(total / n);
	return Array.from({ length: n }, (_, i) => base + (i < total - base * n ? 1 : 0));
}

/**
 * Records one call, split between the users who pay for it. Idempotent by `callId`. A user whose
 * account was deleted while the call ran is left out (SI-563): the others share its cost, and a
 * call for nobody left isn't recorded.
 */
export function recordAiCall(db: Db, call: AiCallRecord) {
	const asked = [...new Set(call.userIds)];
	if (!asked.length) return;
	const existing = new Set(
		db
			.select({ id: users.id })
			.from(users)
			.where(inArray(users.id, asked))
			.all()
			.map((u) => u.id)
	);
	const userIds = asked.filter((id) => existing.has(id));
	if (!userIds.length) return;
	const tokensIn = shares(call.tokensIn, userIds.length);
	const tokensOut = shares(call.tokensOut, userIds.length);
	db.insert(aiCalls)
		.values(
			userIds.map((userId, i) => ({
				callId: call.callId,
				userId,
				stage: call.stage,
				itemId: call.itemId ?? null,
				kind: call.kind,
				model: call.model,
				tokensIn: tokensIn[i] ?? 0,
				tokensOut: tokensOut[i] ?? 0,
				costUsd: call.costUsd / userIds.length,
				ownKey: call.ownKey ?? false,
				createdAt: call.at
			}))
		)
		.onConflictDoNothing()
		.run();
}

/**
 * The user's monthly AI budget in US dollars. 0 means no paid calls at all. Never above the
 * account's limit (SI-563), even when the user set more before an admin lowered it.
 */
export function aiBudget(db: Db, userId: string): number {
	const row = db
		.select({ preferences: userSettings.preferences })
		.from(userSettings)
		.where(eq(userSettings.userId, userId))
		.get();
	const stored = row?.preferences?.[BUDGET_KEY];
	const budget =
		typeof stored === 'number' && Number.isFinite(stored) && stored >= 0
			? stored
			: DEFAULT_MONTHLY_BUDGET_USD;
	const limit = aiBudgetLimit(db, userId);
	return limit === null ? budget : Math.min(budget, limit);
}

/**
 * Sets the user's monthly AI budget. Throws RangeError for a negative, non-finite or too high
 * value, and QuotaError above the account's limit (SI-563).
 */
export function setAiBudget(db: Db, userId: string, usd: number): number {
	if (!Number.isFinite(usd) || usd < 0 || usd > MAX_MONTHLY_BUDGET_USD)
		throw new RangeError(`The budget must be between 0 and ${MAX_MONTHLY_BUDGET_USD} dollars.`);
	const limit = aiBudgetLimit(db, userId);
	if (limit !== null && usd > limit) {
		throw new QuotaError(
			'aiBudget',
			limit,
			`Your account’s budget can be at most ${limit} dollars a month. An admin can raise it.`
		);
	}
	const value = Math.round(usd * 100) / 100;
	const json = JSON.stringify({ [BUDGET_KEY]: value });
	db.insert(userSettings)
		.values({ userId, preferences: { [BUDGET_KEY]: value } })
		.onConflictDoUpdate({
			target: userSettings.userId,
			// json_patch keeps the other preferences.
			set: { preferences: sql`json_patch(${userSettings.preferences}, ${json})` }
		})
		.run();
	return value;
}

/** The user's time zone, for "today" and "this month". UTC when none is set. */
export function userTimeZone(db: Db, userId: string): string {
	const row = db
		.select({ timeZone: userSettings.timeZone })
		.from(userSettings)
		.where(eq(userSettings.userId, userId))
		.get();
	return safeTimeZone(row?.timeZone);
}

/** What the user spent from `since` (inclusive) to `until` (exclusive), in US dollars. */
export function spentBetween(db: Db, userId: string, since: Date, until?: Date): number {
	const row = db
		.select({ total: sql<number>`coalesce(sum(${aiCalls.costUsd}), 0)` })
		.from(aiCalls)
		.where(
			and(
				eq(aiCalls.userId, userId),
				gte(aiCalls.createdAt, since),
				until ? lt(aiCalls.createdAt, until) : undefined
			)
		)
		.get();
	return row?.total ?? 0;
}

export interface BudgetStatus {
	budgetUsd: number;
	/** Spent this calendar month, in the user's time zone. */
	spentUsd: number;
	remainingUsd: number;
	/** Paid stages and calls are skipped until `resetsAt`. */
	reached: boolean;
	monthStart: Date;
	resetsAt: Date;
	/** The user's time zone, which the month and `resetsAt` are in. */
	timeZone: string;
}

export function budgetStatus(db: Db, userId: string, now: Date): BudgetStatus {
	const timeZone = userTimeZone(db, userId);
	const monthStart = startOfMonth(now, timeZone);
	const budgetUsd = aiBudget(db, userId);
	const spentUsd = spentBetween(db, userId, monthStart);
	return {
		budgetUsd,
		spentUsd,
		remainingUsd: Math.max(0, budgetUsd - spentUsd),
		reached: spentUsd >= budgetUsd,
		monthStart,
		resetsAt: startOfNextMonth(now, timeZone),
		timeZone
	};
}

/** Whether the user may make another paid call this month. */
export function withinBudget(db: Db, userId: string, now: Date): boolean {
	// A suspended account makes no paid calls (SI-563): its sources may still be fetched for
	// others, but nothing is paid for it.
	const status = db.select({ status: users.status }).from(users).where(eq(users.id, userId)).get();
	if (status?.status !== 'active') return false;
	return !budgetStatus(db, userId, now).reached;
}

export interface CostGroup {
	calls: number;
	tokensIn: number;
	tokensOut: number;
	costUsd: number;
}

export interface StageCost extends CostGroup {
	stage: string;
	/** Items with at least one call. */
	items: number;
}

export interface ModelCost extends CostGroup {
	model: string;
	kind: AiCallKind;
}

export interface CostOverview extends BudgetStatus {
	todayUsd: number;
	/** This month so far, plus the average of the last seven days for each day that is left. */
	forecastUsd: number;
	byStage: StageCost[];
	byModel: ModelCost[];
	/** What a run of each stage cost per item, over the last 30 days. */
	perItem: StagePerItem[];
	/** The highest budget the account may set (SI-563). Null: no limit (admins). */
	budgetLimitUsd: number | null;
}

const groupColumns = {
	calls: sql<number>`count(*)`,
	tokensIn: sql<number>`coalesce(sum(${aiCalls.tokensIn}), 0)`,
	tokensOut: sql<number>`coalesce(sum(${aiCalls.tokensOut}), 0)`,
	costUsd: sql<number>`coalesce(sum(${aiCalls.costUsd}), 0)`
};

/** Today, this month, the forecast, and this month by stage and by model. */
export function costOverview(db: Db, userId: string, now: Date): CostOverview {
	const status = budgetStatus(db, userId, now);
	const today = startOfDay(now, status.timeZone);
	const thisMonth = and(eq(aiCalls.userId, userId), gte(aiCalls.createdAt, status.monthStart));

	const byStage = db
		.select({
			stage: aiCalls.stage,
			items: sql<number>`count(distinct ${aiCalls.itemId})`,
			...groupColumns
		})
		.from(aiCalls)
		.where(thisMonth)
		.groupBy(aiCalls.stage)
		.orderBy(desc(groupColumns.costUsd))
		.all();
	const byModel = db
		.select({ model: aiCalls.model, kind: aiCalls.kind, ...groupColumns })
		.from(aiCalls)
		.where(thisMonth)
		.groupBy(aiCalls.model, aiCalls.kind)
		.orderBy(desc(groupColumns.costUsd))
		.all();

	// The last seven days, or fewer if the ledger is younger: a first day of calls shouldn't be
	// averaged over a week of nothing.
	const first = db
		.select({ at: sql<number | null>`min(${aiCalls.createdAt})` })
		.from(aiCalls)
		.where(eq(aiCalls.userId, userId))
		.get()?.at;
	const windowStart = new Date(
		Math.max(now.getTime() - FORECAST_DAYS * DAY_MS, first ?? now.getTime())
	);
	const windowDays = Math.max(1, (now.getTime() - windowStart.getTime()) / DAY_MS);
	const daily = spentBetween(db, userId, windowStart) / windowDays;
	const daysLeft = Math.max(0, (status.resetsAt.getTime() - now.getTime()) / DAY_MS);

	return {
		...status,
		todayUsd: spentBetween(db, userId, today),
		forecastUsd: status.spentUsd + daily * daysLeft,
		byStage,
		byModel,
		perItem: costPerItem(db, userId, now),
		budgetLimitUsd: aiBudgetLimit(db, userId)
	};
}

export interface StagePerItem {
	stage: string;
	/** Items the average is over. */
	items: number;
	perItemUsd: number;
}

/** What each stage cost per item over the last 30 days. Stages without calls aren't listed. */
export function costPerItem(db: Db, userId: string, now: Date, stages?: string[]): StagePerItem[] {
	if (stages && !stages.length) return [];
	const rows = db
		.select({
			stage: aiCalls.stage,
			items: sql<number>`count(distinct ${aiCalls.itemId})`,
			costUsd: sql<number>`sum(${aiCalls.costUsd})`
		})
		.from(aiCalls)
		.where(
			and(
				eq(aiCalls.userId, userId),
				isNotNull(aiCalls.itemId),
				gte(aiCalls.createdAt, new Date(now.getTime() - ESTIMATE_DAYS * DAY_MS)),
				stages ? inArray(aiCalls.stage, stages) : undefined
			)
		)
		.groupBy(aiCalls.stage)
		.all();
	return rows
		.filter((row) => row.items > 0)
		.map((row) => ({ stage: row.stage, items: row.items, perItemUsd: row.costUsd / row.items }));
}

export interface CostEstimate {
	items: number;
	/** The estimate for the stages with a history. */
	costUsd: number;
	perItemUsd: number;
	/** Paid stages with no calls in the last 30 days: not part of the estimate. */
	unknownStages: string[];
}

/**
 * What running `stages` over `items` items would cost, from what they cost per item over the
 * last 30 days. For "Run again" and, later, bulk re-runs ("re-score last 30 days ≈ $0.40").
 */
export function estimateCost(
	db: Db,
	userId: string,
	options: { items: number; stages: string[]; now: Date }
): CostEstimate {
	const known = costPerItem(db, userId, options.now, options.stages);
	const perItemUsd = known.reduce((sum, stage) => sum + stage.perItemUsd, 0);
	return {
		items: options.items,
		costUsd: perItemUsd * options.items,
		perItemUsd,
		unknownStages: options.stages.filter((stage) => !known.some((k) => k.stage === stage))
	};
}

/**
 * The instance key's spend from `since`, for checking the ledger against OpenRouter's. Calls paid
 * with users' own keys (SI-564) are left out: OpenRouter counts them on those keys.
 */
export function instanceSpentSince(db: Db, since: Date): { calls: number; costUsd: number } {
	const row = db
		.select({
			calls: sql<number>`count(distinct ${aiCalls.callId})`,
			costUsd: sql<number>`coalesce(sum(${aiCalls.costUsd}), 0)`
		})
		.from(aiCalls)
		.where(and(gte(aiCalls.createdAt, since), eq(aiCalls.ownKey, false)))
		.get();
	return { calls: row?.calls ?? 0, costUsd: row?.costUsd ?? 0 };
}
