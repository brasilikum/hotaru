// Ranking: the "For you" order (SI-542). One formula, in two places: in SQL, to sort the stream,
// and in TypeScript, to explain an item's place ("why am I seeing this?"). ranking.spec.ts
// checks that the two agree. docs/ranking.md
import { eq, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { Db } from '../db/client.ts';
import { itemKeywords, keywords, subscriptions, userItems, userSettings } from '../db/schema.ts';
import { researchFactsAdjustment } from './research.ts';
import { storySize } from './stories.ts';

/**
 * How much each part of the rank counts, per user (user_settings.preferences.ranking). A factor
 * of 0 turns a part off, 1 is the default, 3 the most.
 */
export interface RankingSettings {
	/** Your keywords' weights (SI-537). */
	keywords: number;
	/** The source's weight (SI-538). */
	source: number;
	/** The gate's scores (SI-541). */
	signal: number;
	facts: number;
	/** Less Hype ranks higher. */
	hype: number;
	/** How many sources carry the story (SI-540). */
	story: number;
	/** Freshness: after this many hours an item has lost one point. */
	halfLifeHours: number;
}

export const RANKING_FACTORS = ['keywords', 'source', 'signal', 'facts', 'hype', 'story'] as const;
export type RankingFactor = (typeof RANKING_FACTORS)[number];

export const MIN_FACTOR = 0;
export const MAX_FACTOR = 3;
/** The half-lives offered in Settings → Ranking; the API takes any whole hour in between. */
export const HALF_LIVES = [6, 12, 24, 48, 96, 168] as const;
export const MIN_HALF_LIFE = 1;
export const MAX_HALF_LIFE = 720;

export const DEFAULT_RANKING_SETTINGS: RankingSettings = {
	keywords: 1,
	source: 1,
	signal: 1,
	facts: 1,
	hype: 1,
	story: 1,
	halfLifeHours: 24
};

/** The keywords' part is the sum of their weights in hundreds, kept within ±2. */
export const MAX_KEYWORD_POINTS = 2;

/** The story's part is log2 of how many sources carry it, kept within 2 (four sources). */
export const MAX_STORY_POINTS = 2;

/**
 * The time freshness counts from in the sort key. Any fixed time works; this one keeps the key
 * small. Freshness itself is relative to now, but the order doesn't depend on now (see rankKey).
 */
export const RANK_EPOCH = Date.UTC(2026, 0, 1);

const HOUR = 3_600_000;

/** A factor within the allowed range, rounded to two places, or undefined. */
export function validFactor(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
	if (value < MIN_FACTOR || value > MAX_FACTOR) return undefined;
	return Math.round(value * 100) / 100;
}

/** A half-life in whole hours within the allowed range, or undefined. */
export function validHalfLife(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
	return value >= MIN_HALF_LIFE && value <= MAX_HALF_LIFE ? value : undefined;
}

/** The user's ranking settings, with the defaults for anything not stored or not valid. */
export function rankingSettings(db: Db, userId: string): RankingSettings {
	const row = db
		.select({ preferences: userSettings.preferences })
		.from(userSettings)
		.where(eq(userSettings.userId, userId))
		.get();
	const stored = (row?.preferences?.ranking ?? {}) as Partial<
		Record<keyof RankingSettings, unknown>
	>;
	const settings = { ...DEFAULT_RANKING_SETTINGS };
	for (const factor of RANKING_FACTORS)
		settings[factor] = validFactor(stored[factor]) ?? settings[factor];
	settings.halfLifeHours = validHalfLife(stored.halfLifeHours) ?? settings.halfLifeHours;
	return settings;
}

/**
 * Stores the user's ranking settings; values out of range are left as they were. The stream
 * reads them when it ranks, so a change counts at once.
 */
export function updateRankingSettings(
	db: Db,
	userId: string,
	patch: Partial<RankingSettings>
): RankingSettings {
	const next = rankingSettings(db, userId);
	for (const factor of RANKING_FACTORS)
		if (patch[factor] !== undefined) next[factor] = validFactor(patch[factor]) ?? next[factor];
	if (patch.halfLifeHours !== undefined)
		next.halfLifeHours = validHalfLife(patch.halfLifeHours) ?? next.halfLifeHours;
	db.insert(userSettings)
		.values({ userId, preferences: { ranking: next } })
		.onConflictDoUpdate({
			target: userSettings.userId,
			// json_patch keeps the other preferences.
			set: {
				preferences: sql`json_patch(${userSettings.preferences}, ${JSON.stringify({ ranking: next })})`
			}
		})
		.run();
	return rankingSettings(db, userId);
}

/** What an item's rank is made of: the parts, in points. */
export interface RankInput {
	/** The item's keywords; paused ones don't count. */
	keywords: { weight: number; paused: boolean }[];
	/** 0.1–2, 1 neutral. */
	sourceWeight: number;
	signal: number | null;
	facts: number | null;
	hype: number | null;
	/** Sources that carry the item's story, its own included (SI-540). 1 without a story. */
	storySize?: number;
	/**
	 * The claim check's Facts adjustment (SI-551), in points before the user's factor: up for
	 * supported claims, down for disputed ones. 0 or absent without a check.
	 */
	researchAdjustment?: number;
	publishedAt: Date | string;
}

/**
 * An item's rank, part by part, in points. A point doubles an item's standing; freshness takes
 * one point per half-life of age. A part with nothing to go on (no keywords, no scores) is 0.
 */
export interface RankBreakdown {
	/** The sum of the parts. */
	total: number;
	keywords: number;
	source: number;
	signal: number;
	facts: number;
	hype: number;
	story: number;
	/** Minus the item's age in half-lives; above zero for an item dated ahead of now. */
	freshness: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The parts of the rank that don't depend on time (quality), before the user's factors. */
function baseParts(entry: RankInput) {
	const keywordSum = entry.keywords.reduce((sum, k) => (k.paused ? sum : sum + k.weight), 0);
	return {
		keywords: clamp(keywordSum / 100, -MAX_KEYWORD_POINTS, MAX_KEYWORD_POINTS),
		source: Math.log2(entry.sourceWeight),
		signal: entry.signal === null ? 0 : (entry.signal - 0.5) * 2,
		facts: (entry.facts === null ? 0 : (entry.facts - 0.5) * 2) + (entry.researchAdjustment ?? 0),
		hype: entry.hype === null ? 0 : (0.5 - entry.hype) * 2,
		story: Math.min(MAX_STORY_POINTS, Math.log2(Math.max(1, entry.storySize ?? 1)))
	};
}

/** Why an item ranks where it does, as of `now`. Mirrors rankKey() in SQL. */
export function rankBreakdown(
	entry: RankInput,
	settings: RankingSettings,
	now: Date = new Date()
): RankBreakdown {
	const base = baseParts(entry);
	// Not clamped: an item dated ahead of now (a scheduled post, a wrong time zone) ranks ahead in
	// SQL too, and the breakdown says so.
	const age = now.getTime() - new Date(entry.publishedAt).getTime();
	const parts = {
		keywords: base.keywords * settings.keywords,
		source: base.source * settings.source,
		signal: base.signal * settings.signal,
		facts: base.facts * settings.facts,
		hype: base.hype * settings.hype,
		story: base.story * settings.story,
		freshness: -age / (settings.halfLifeHours * HOUR)
	};
	const total = Object.values(parts).reduce((sum, part) => sum + part, 0);
	return { total, ...parts };
}

/**
 * The "For you" sort key, descending, in thousandths of a point: the quality parts plus the
 * item's publish time in half-lives since RANK_EPOCH. Ordering by quality − age / half-life is
 * the same as ordering by quality + publishedAt / half-life, since now is the same for every
 * item. So the key doesn't move while the reader pages, and a cursor holds it exactly.
 *
 * For a query that joins items, user_items and the user's subscriptions. The keywords' part is
 * one key range in item_keywords per row; the story's part one range in items_story_idx (SI-540). Nothing is stored, so a changed weight counts at once.
 */
export function rankKey(settings: RankingSettings): SQL<number> {
	const keywordSum = sql`(select coalesce(sum(${keywords.weight}), 0) from ${itemKeywords} inner join ${keywords} on ${keywords.id} = ${itemKeywords.keywordId} where ${itemKeywords.userId} = ${userItems.userId} and ${itemKeywords.itemId} = ${userItems.itemId} and ${keywords.paused} = 0)`;
	const score = (column: AnySQLiteColumn, invert = false) =>
		invert ? sql`coalesce((0.5 - ${column}) * 2, 0)` : sql`coalesce((${column} - 0.5) * 2, 0)`;
	const quality = sql`(
		${settings.keywords} * max(${-MAX_KEYWORD_POINTS}, min(${MAX_KEYWORD_POINTS}, ${keywordSum} / 100.0))
		+ ${settings.source} * log2(coalesce(${subscriptions.weight}, 1))
		+ ${settings.signal} * ${score(userItems.signal)}
		+ ${settings.facts} * (${score(userItems.facts)} + ${researchFactsAdjustment})
		+ ${settings.hype} * ${score(userItems.hype, true)}
		+ ${settings.story} * min(${MAX_STORY_POINTS}, log2(${storySize}))
	)`;
	// * 1.0: integer over integer would divide whole numbers in SQLite.
	const time = sql`((${userItems.publishedAt} - ${RANK_EPOCH}) * 1.0 / ${settings.halfLifeHours * HOUR})`;
	return sql<number>`cast(round((${quality} + ${time}) * 1000) as integer)`;
}

/** rankKey() in TypeScript, for tests: the same number, give or take float rounding. */
export function rankKeyOf(entry: RankInput, settings: RankingSettings): number {
	const base = baseParts(entry);
	const quality = RANKING_FACTORS.reduce((sum, factor) => sum + base[factor] * settings[factor], 0);
	const time =
		(new Date(entry.publishedAt).getTime() - RANK_EPOCH) / (settings.halfLifeHours * HOUR);
	return Math.round((quality + time) * 1000);
}
