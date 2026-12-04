// Your own Signal, Facts and Hype labels (SI-545), against the gate's scores (SI-541). A labeled
// item is your verdict on all three: a label you set says yes, one you left off says no. The AI
// says yes at a score of 50 or more. Where the two differ, the item is a disagreement: the list
// that helps tune the prompts, and the agreement rate the feedback loop tracks (SI-546).
// docs/labels.md
import { and, desc, eq, gte, isNotNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { Db } from '../db/client.ts';
import {
	ITEM_LABELS,
	items,
	sources,
	subscriptions,
	userItems,
	type ItemLabel
} from '../db/schema.ts';
import { streamColumns } from './items.ts';

/** A score at or above this is the AI saying yes. */
export const LABEL_THRESHOLD = 0.5;

const scoreColumn: Record<ItemLabel, AnySQLiteColumn> = {
	signal: userItems.signal,
	facts: userItems.facts,
	hype: userItems.hype
};

/** Whether the user's labels include `label`, in SQL. */
const hasLabel = (label: ItemLabel) =>
	sql`exists (select 1 from json_each(${userItems.labels}) where value = ${label})`;

/** The user and the AI differ on `label`: one says yes, the other no. Unscored: no verdict. */
const differs = (label: ItemLabel) =>
	sql`(${scoreColumn[label]} is not null and (${hasLabel(label)}) <> (${scoreColumn[label]} >= ${LABEL_THRESHOLD}))`;

/** One of the three, for an item: your verdict, the AI's score, and whether they agree. */
export interface LabelVerdict {
	label: ItemLabel;
	mine: boolean;
	/** The AI's score, 0–1. Null: not scored. */
	ai: number | null;
	/** Null when the AI has no score. */
	agrees: boolean | null;
}

/** The three verdicts of a labeled item. */
export function labelVerdicts(entry: {
	labels: ItemLabel[];
	signal: number | null;
	facts: number | null;
	hype: number | null;
}): LabelVerdict[] {
	return ITEM_LABELS.map((label) => {
		const mine = entry.labels.includes(label);
		const ai = entry[label];
		return { label, mine, ai, agrees: ai === null ? null : mine === ai >= LABEL_THRESHOLD };
	});
}

/** The labels as stored: known ones only, each once, in a fixed order. */
export function normalizeLabels(labels: readonly string[]): ItemLabel[] {
	return ITEM_LABELS.filter((label) => labels.includes(label));
}

/** Position in the disagreements list: the last entry of the previous page. */
export interface LabeledCursor {
	labeledAt: Date;
	itemId: string;
}

/**
 * The user's labeled items where the AI disagrees on at least one label, most recently labeled
 * first. Also items of paused or unfollowed sources: a label is the user's own. Served by
 * user_items_labeled_idx.
 */
export function labelDisagreements(
	db: Db,
	userId: string,
	options: { limit?: number; after?: LabeledCursor } = {}
) {
	const { limit = 50, after } = options;
	return db
		.select({ ...streamColumns, labeledAt: userItems.labeledAt })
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
				isNotNull(userItems.labeledAt),
				after
					? or(
							lt(userItems.labeledAt, after.labeledAt),
							and(eq(userItems.labeledAt, after.labeledAt), lt(userItems.itemId, after.itemId))
						)
					: undefined,
				or(...ITEM_LABELS.map(differs))
			)
		)
		.orderBy(desc(userItems.labeledAt), desc(userItems.itemId))
		.limit(limit)
		.all()
		.map((entry) => ({ ...entry, verdicts: labelVerdicts(entry) }));
}

/** How often the AI and the user agree on one label, or on all three. */
export interface Agreement {
	/** Verdicts compared: labeled items with a score. */
	total: number;
	agree: number;
	/** agree / total, 0–1. Null without anything to compare. */
	rate: number | null;
}

export interface LabelAgreement {
	/** Labeled items, scored or not. */
	labeled: number;
	overall: Agreement;
	byLabel: Record<ItemLabel, Agreement>;
}

const agreement = (agree: number, total: number): Agreement => ({
	total,
	agree,
	rate: total ? agree / total : null
});

/**
 * The agreement rate between the AI and the user's labels, over the items they labeled (since
 * `since`, by when they labeled them). One SQL pass over user_items_labeled_idx.
 */
export function labelAgreement(
	db: Db | Parameters<Parameters<Db['transaction']>[0]>[0],
	userId: string,
	options: { since?: Date; until?: Date } = {}
): LabelAgreement {
	const columns: Record<string, SQL<number>> = {
		labeled: sql<number>`count(*)`.mapWith(Number)
	};
	for (const label of ITEM_LABELS) {
		columns[`${label}Total`] =
			sql<number>`coalesce(sum(${scoreColumn[label]} is not null), 0)`.mapWith(Number);
		columns[`${label}Agree`] =
			sql<number>`coalesce(sum(${scoreColumn[label]} is not null and not ${differs(label)}), 0)`.mapWith(
				Number
			);
	}
	const row = db
		.select(columns)
		.from(userItems)
		.where(
			and(
				eq(userItems.userId, userId),
				isNotNull(userItems.labeledAt),
				options.since ? gte(userItems.labeledAt, options.since) : undefined,
				options.until ? lt(userItems.labeledAt, options.until) : undefined
			)
		)
		.get() as Record<string, number>;
	const byLabel = Object.fromEntries(
		ITEM_LABELS.map((label) => [
			label,
			agreement(row[`${label}Agree`] ?? 0, row[`${label}Total`] ?? 0)
		])
	) as Record<ItemLabel, Agreement>;
	const total = ITEM_LABELS.reduce((sum, label) => sum + byLabel[label].total, 0);
	const agree = ITEM_LABELS.reduce((sum, label) => sum + byLabel[label].agree, 0);
	return { labeled: row.labeled ?? 0, overall: agreement(agree, total), byLabel };
}
