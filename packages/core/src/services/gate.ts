// The gate (SI-539): is an item worth the user's attention? Its settings, the code rule for
// items without text, and the verdicts it stores on user_items. The stage that calls jev is
// pipeline/stages/gate.ts. docs/gate.md
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import type { CheckResult } from './checks.ts';
import { htmlToText } from '../feeds/normalize.ts';
import {
	items,
	sources,
	subscriptions,
	tags,
	userItems,
	userSettings,
	type GateReason,
	type GateVerdict
} from '../db/schema.ts';

/** Where the spike put the threshold (SI-513): 2 of 78 good items lost. */
export const DEFAULT_GATE_THRESHOLD = 0.35;
export const MIN_GATE_THRESHOLD = 0.05;
export const MAX_GATE_THRESHOLD = 0.95;

/**
 * Items with less text than this aren't sent to a model: jev and GPT-6 Luna both let them
 * through, though they are mostly empty or teaser posts (SI-513).
 */
export const MIN_GATE_TEXT_CHARS = 50;

/** How much of the item's text jev reads: as in the spike's triage run. */
export const GATE_TEXT_CHARS = 2400;

export const MAX_INTERESTS = 50;
export const MAX_INTEREST_LENGTH = 80;
/** The longest interests text kept, about MAX_INTERESTS lines of MAX_INTEREST_LENGTH. */
export const MAX_INTERESTS_TEXT = 4000;

export interface GateSettings {
	/**
	 * What the user reads about, one interest per line (commas also separate). Empty: the
	 * names of their tags, which are usually their topics.
	 */
	interests: string;
	/** Items below this worth (0–1) are filtered out. */
	threshold: number;
}

export const DEFAULT_GATE_SETTINGS: GateSettings = {
	interests: '',
	threshold: DEFAULT_GATE_THRESHOLD
};

/** The user's gate settings, from user_settings.preferences.gate. */
export function gateSettings(db: Db, userId: string): GateSettings {
	const row = db
		.select({ preferences: userSettings.preferences })
		.from(userSettings)
		.where(eq(userSettings.userId, userId))
		.get();
	const stored = (row?.preferences?.gate ?? {}) as Partial<Record<keyof GateSettings, unknown>>;
	return {
		interests:
			typeof stored.interests === 'string'
				? stored.interests.slice(0, MAX_INTERESTS_TEXT)
				: DEFAULT_GATE_SETTINGS.interests,
		threshold: validThreshold(stored.threshold) ?? DEFAULT_GATE_SETTINGS.threshold
	};
}

/** A threshold within the allowed range, rounded to two places, or undefined. */
export function validThreshold(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
	if (value < MIN_GATE_THRESHOLD || value > MAX_GATE_THRESHOLD) return undefined;
	return Math.round(value * 100) / 100;
}

/** The interests text with its lines sorted alphabetically, ignoring case, and blank lines dropped. */
export function sortInterests(text: string): string {
	return text
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
		.join('\n');
}

/**
 * Stores the user's gate settings, with the interests sorted. A new threshold applies at once to
 * the items jev already judged: their stored worth is compared again, without a model call. New
 * interests only apply to items judged from now on.
 */
export function updateGateSettings(
	db: Db,
	userId: string,
	patch: Partial<GateSettings>
): GateSettings {
	const current = gateSettings(db, userId);
	const next: GateSettings = {
		interests:
			patch.interests !== undefined
				? sortInterests(patch.interests.slice(0, MAX_INTERESTS_TEXT))
				: current.interests,
		threshold:
			patch.threshold !== undefined
				? (validThreshold(patch.threshold) ?? current.threshold)
				: current.threshold
	};
	db.transaction((tx) => {
		tx.insert(userSettings)
			.values({ userId, preferences: { gate: next } })
			.onConflictDoUpdate({
				target: userSettings.userId,
				// json_patch keeps the other preferences.
				set: {
					preferences: sql`json_patch(${userSettings.preferences}, ${JSON.stringify({ gate: next })})`
				}
			})
			.run();
		if (next.threshold !== current.threshold)
			tx.update(userItems)
				.set({ gate: verdictSql(next.threshold) })
				.where(
					and(
						eq(userItems.userId, userId),
						eq(userItems.gateReason, 'worth'),
						isNotNull(userItems.worth)
					)
				)
				.run();
	});
	return gateSettings(db, userId);
}

const verdictSql = (threshold: number) =>
	sql<GateVerdict>`case when ${userItems.worth} >= ${threshold} then 'passed' else 'filtered' end`;

/** Whether an item with this worth passes the threshold. */
export function passes(worth: number, threshold: number): boolean {
	return worth >= threshold;
}

/** The interests as a list: one per line or comma, trimmed, without duplicates. */
export function parseInterests(text: string): string[] {
	const seen = new Map<string, string>();
	for (const raw of text.split(/[\n,]/)) {
		const interest = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_INTEREST_LENGTH).trim();
		if (interest && !seen.has(interest.toLowerCase())) seen.set(interest.toLowerCase(), interest);
	}
	return [...seen.values()].slice(0, MAX_INTERESTS);
}

/** What the gate tells jev the user reads about: their interests, or else their tags. */
export function readerInterests(db: Db, userId: string, settings = gateSettings(db, userId)) {
	const interests = parseInterests(settings.interests);
	if (interests.length) return interests;
	return db
		.select({ name: tags.name })
		.from(tags)
		.where(eq(tags.userId, userId))
		.orderBy(asc(tags.name))
		.limit(MAX_INTERESTS)
		.all()
		.map((tag) => tag.name);
}

/** What the gate reads of one user's item. Undefined when the item left their stream. */
export interface GateItem {
	title: string;
	sourceTitle: string;
	publishedAt: Date;
	/** The extracted text, or the feed's text when the extract stage hasn't stored any. */
	text: string;
	isVideo: boolean;
	alwaysShow: boolean;
	/** The gate's verdict so far: null until judged. */
	gate: GateVerdict | null;
}

export function gateItem(db: Db, userId: string, itemId: string): GateItem | undefined {
	const row = db
		.select({
			title: items.title,
			sourceTitle: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
			publishedAt: items.publishedAt,
			text: items.text,
			content: items.content,
			excerpt: items.excerpt,
			videoKind: items.videoKind,
			sourceType: sources.type,
			alwaysShow: subscriptions.alwaysShow,
			gate: userItems.gate
		})
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.innerJoin(
			subscriptions,
			and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
		)
		.where(and(eq(userItems.userId, userId), eq(userItems.itemId, itemId)))
		.get();
	if (!row) return undefined;
	const text = (row.text ?? (htmlToText(row.content) || htmlToText(row.excerpt))).trim();
	return {
		title: row.title,
		sourceTitle: row.sourceTitle,
		publishedAt: row.publishedAt,
		text,
		isVideo: row.videoKind !== null || row.sourceType === 'youtube',
		alwaysShow: row.alwaysShow,
		gate: row.gate
	};
}

/** jev's (or the fallback's) judgement of an item. Scores are 0–1. Plain JSON, for once(). */
export type Triage = {
	model: string;
	/** jev, or GPT-6 Luna when jev failed. */
	engine: 'jev' | 'fallback';
	worth: number;
	hype: number | null;
	facts: number | null;
	signal: number | null;
	/**
	 * The answers to the user's own checks (SI-567). Missing in memos from before checks
	 * existed. docs/checks.md
	 */
	checks?: CheckResult[];
};

export interface GateResult {
	verdict: GateVerdict;
	reason: GateReason;
	triage?: Triage;
}

/** Stores the gate's verdict on a user's item. Runs again harmlessly: it overwrites. */
export function storeGateResult(
	db: Pick<Db, 'update'>,
	userId: string,
	itemId: string,
	result: GateResult,
	now: Date
) {
	const { triage } = result;
	db.update(userItems)
		.set({
			gate: result.verdict,
			gateReason: result.reason,
			worth: triage?.worth ?? null,
			hype: triage?.hype ?? null,
			facts: triage?.facts ?? null,
			signal: triage?.signal ?? null,
			gateModel: triage?.model ?? null,
			gatedAt: now
		})
		.where(and(eq(userItems.userId, userId), eq(userItems.itemId, itemId)))
		.run();
}
