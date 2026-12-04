// Filters and mute words (SI-554): rules that mute a user's items before they reach the stream or
// the AI pipeline. A muted item stays findable in search, with the rule that muted it.
// docs/filters.md
import {
	and,
	asc,
	count,
	desc,
	eq,
	gt,
	inArray,
	isNull,
	lte,
	or,
	sql,
	type SQL
} from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import {
	FILTER_FIELDS,
	FILTER_VIDEO_KINDS,
	filterRules,
	itemPipeline,
	items,
	sources,
	subscriptions,
	userItems,
	type FilterCondition,
	type FilterField
} from '../db/schema.ts';

/** A database or a transaction: what the helpers below run on. */
type Tx = Pick<Db, 'select' | 'selectDistinct' | 'insert' | 'update' | 'delete' | 'run' | 'all'>;

export const MAX_FILTER_CONDITIONS = 5;
export const MAX_FILTER_RULES = 200;
export const MAX_FILTER_TEXT_LENGTH = 100;
export const MAX_FILTER_NAME_LENGTH = 100;
/**
 * Items a rule lets go (deleted, paused, expired) go into the AI pipeline when they reached the
 * stream at most this long ago. Older ones would cost money for news nobody reads any more.
 */
export const REQUEUE_WITHIN_MS = 7 * 86_400_000;

/** Large IN lists in chunks, under SQLite's limit on bound values. */
const CHUNK = 500;

export type FilterErrorKind = 'not_found' | 'invalid' | 'too_many';

export class FilterError extends Error {
	readonly kind: FilterErrorKind;
	constructor(kind: FilterErrorKind, message: string) {
		super(message);
		this.name = 'FilterError';
		this.kind = kind;
	}
}

export type FilterRuleStatus = 'active' | 'paused' | 'expired';

/** A filter rule as the settings and the API show it. */
export interface FilterRuleView {
	id: string;
	name: string;
	/** The conditions in words, such as "“election” anywhere and from The Daily". */
	description: string;
	conditions: FilterCondition[];
	enabled: boolean;
	expiresAt: Date | null;
	/** active: mutes new and existing items. paused: turned off. expired: past `expiresAt`. */
	status: FilterRuleStatus;
	/** Items the rule mutes now. */
	mutedCount: number;
	createdAt: Date;
	updatedAt: Date;
}

export interface FilterRuleInput {
	/** Optional: without one, the rule is named after its conditions. */
	name?: string | null;
	conditions: FilterCondition[];
	enabled?: boolean;
	/** When the rule stops muting, such as in 7 days. Null: never. */
	expiresAt?: Date | null;
}

export type FilterRulePatch = Partial<FilterRuleInput>;

/** An item a rule would mute, for its preview. */
export interface FilterPreviewItem {
	itemId: string;
	title: string;
	sourceTitle: string;
	publishedAt: Date;
}

export interface FilterPreview {
	/** "This rule would hide 23 items": items it would mute that no other rule mutes yet. */
	count: number;
	/** The newest of them. */
	items: FilterPreviewItem[];
}

const FIELD_WORDS: Record<FilterField, string> = {
	any: 'anywhere',
	title: 'in the title',
	content: 'in the text',
	author: 'by author'
};

/** Rules in effect at `now`: turned on and not expired. */
const activeRules = (now: Date) =>
	and(
		eq(filterRules.enabled, true),
		or(isNull(filterRules.expiresAt), gt(filterRules.expiresAt, now))
	);

function statusOf(rule: { enabled: boolean; expiresAt: Date | null }, now: Date): FilterRuleStatus {
	if (rule.expiresAt && rule.expiresAt <= now) return 'expired';
	return rule.enabled ? 'active' : 'paused';
}

/**
 * Checks and cleans conditions: one to five, words trimmed and with a letter or digit, sources
 * the user follows. Throws FilterError `invalid`.
 */
export function normalizeConditions(
	db: Tx,
	userId: string,
	conditions: readonly FilterCondition[]
): FilterCondition[] {
	if (!conditions.length) throw new FilterError('invalid', 'Add at least one condition.');
	if (conditions.length > MAX_FILTER_CONDITIONS)
		throw new FilterError('invalid', `A rule has at most ${MAX_FILTER_CONDITIONS} conditions.`);
	const clean: FilterCondition[] = [];
	for (const condition of conditions) {
		if (condition.type === 'text') {
			const value = condition.value.trim().replace(/\s+/gu, ' ');
			if (!/[\p{L}\p{N}]/u.test(value))
				throw new FilterError('invalid', 'Words to mute need a letter or a digit.');
			if (value.length > MAX_FILTER_TEXT_LENGTH)
				throw new FilterError(
					'invalid',
					`Words to mute are at most ${MAX_FILTER_TEXT_LENGTH} characters.`
				);
			if (!FILTER_FIELDS.includes(condition.field))
				throw new FilterError('invalid', 'Choose where to look for the words.');
			clean.push({
				type: 'text',
				field: condition.field,
				value,
				...(condition.negate ? { negate: true } : {})
			});
		} else if (condition.type === 'source') {
			const followed = db
				.select({ id: subscriptions.id })
				.from(subscriptions)
				.where(
					and(eq(subscriptions.userId, userId), eq(subscriptions.sourceId, condition.sourceId))
				)
				.get();
			if (!followed) throw new FilterError('invalid', 'Choose a source you follow.');
			clean.push({ type: 'source', sourceId: condition.sourceId });
		} else if (condition.type === 'video') {
			if (!FILTER_VIDEO_KINDS.includes(condition.kind))
				throw new FilterError('invalid', 'Choose Shorts or live streams.');
			clean.push({ type: 'video', kind: condition.kind });
		} else {
			throw new FilterError('invalid', 'Unknown condition.');
		}
	}
	// "Without “rust”" alone would mute nearly everything you follow.
	if (clean.every((c) => c.type === 'text' && c.negate))
		throw new FilterError(
			'invalid',
			'Add a source or other condition: “without” words alone would mute nearly everything.'
		);
	return clean;
}

/** The user's titles for the sources the conditions name. */
function sourceTitles(db: Tx, userId: string, conditions: readonly FilterCondition[]) {
	const ids = conditions.flatMap((c) => (c.type === 'source' ? [c.sourceId] : []));
	if (!ids.length) return new Map<string, string>();
	return new Map(
		db
			.select({
				id: sources.id,
				title: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`
			})
			.from(sources)
			.leftJoin(
				subscriptions,
				and(eq(subscriptions.sourceId, sources.id), eq(subscriptions.userId, userId))
			)
			.where(inArray(sources.id, ids))
			.all()
			.map((row) => [row.id, row.title])
	);
}

/**
 * The conditions in words: "“election” anywhere and from The Daily", or "from The Daily and
 * without “rust” in the title".
 */
export function describeConditions(
	conditions: readonly FilterCondition[],
	titles: ReadonlyMap<string, string> = new Map()
): string {
	// Words first, then videos, then the source, then the words it's without: "“deal” in the title
	// and from The Daily".
	const order = (c: FilterCondition) =>
		c.type === 'text' ? (c.negate ? 3 : 0) : c.type === 'video' ? 1 : 2;
	return [...conditions]
		.sort((a, b) => order(a) - order(b))
		.map((c) => {
			if (c.type === 'text')
				return `${c.negate ? 'without ' : ''}“${c.value}” ${FIELD_WORDS[c.field]}`;
			if (c.type === 'source')
				return `from ${titles.get(c.sourceId) ?? 'a source you no longer follow'}`;
			return c.kind === 'short' ? 'YouTube Shorts' : 'YouTube live streams';
		})
		.join(' and ');
}

/** The name a rule gets when it's given none: "Mute “election” anywhere". */
function defaultName(description: string): string {
	const name = `Mute ${description}`;
	return name.length > MAX_FILTER_NAME_LENGTH
		? `${name.slice(0, MAX_FILTER_NAME_LENGTH - 1)}…`
		: name;
}

/** The item's text for a text condition: the clean text, or the content's, or the excerpt. */
const contentText = sql`coalesce(${items.text}, html_text(${items.content}), ${items.excerpt})`;

/** SQL that holds for an item (`items`) that meets all the conditions. */
function matches(conditions: readonly FilterCondition[]): SQL {
	return and(
		...conditions.map((c): SQL => {
			if (c.type === 'source') return eq(items.sourceId, c.sourceId);
			if (c.type === 'video') return eq(items.videoKind, c.kind);
			const title = sql`mute_match(${items.title}, ${c.value})`;
			const author = sql`mute_match(${items.author}, ${c.value})`;
			const content = sql`mute_match(${contentText}, ${c.value})`;
			const found =
				c.field === 'title'
					? sql`${title} = 1`
					: c.field === 'author'
						? sql`${author} = 1`
						: c.field === 'content'
							? sql`${content} = 1`
							: sql`(${title} = 1 or ${author} = 1 or ${content} = 1)`;
			// mute_match answers 0 or 1, never null, so "not" holds for an item without the words.
			return c.negate ? sql`not (${found})` : found;
		})
	)!;
}

/** Holds for a user_items row whose item meets the conditions. Rules (action-rules.ts) match with it too. */
export const itemMatches = (conditions: readonly FilterCondition[]) =>
	sql`exists (select 1 from ${items} where ${items.id} = ${userItems.itemId} and ${matches(conditions)})`;

type Scope = { itemIds: readonly string[] } | { sourceId: string } | 'all';

function chunks<T>(list: readonly T[]): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
	return out;
}

/** Mutes the user's items in `scope` that the rule matches and no rule mutes yet. */
function applyRule(
	tx: Tx,
	rule: { id: string; userId: string; conditions: FilterCondition[] },
	scope: Scope,
	now: Date
): number {
	const run = (where: SQL | undefined) =>
		tx
			.update(userItems)
			.set({ mutedBy: rule.id, mutedAt: now })
			.where(
				and(
					eq(userItems.userId, rule.userId),
					isNull(userItems.mutedBy),
					where,
					itemMatches(rule.conditions)
				)
			)
			.run().changes;
	if (scope === 'all') return run(undefined);
	if ('sourceId' in scope)
		return run(
			inArray(
				userItems.itemId,
				tx.select({ id: items.id }).from(items).where(eq(items.sourceId, scope.sourceId))
			)
		);
	let changed = 0;
	for (const ids of chunks(scope.itemIds)) changed += run(inArray(userItems.itemId, ids));
	return changed;
}

/** The user's rules in effect, oldest first: the first that matches mutes the item. */
function rulesInEffect(tx: Tx, userIds: readonly string[], now: Date) {
	if (!userIds.length) return [];
	return tx
		.select({ id: filterRules.id, userId: filterRules.userId, conditions: filterRules.conditions })
		.from(filterRules)
		.where(and(inArray(filterRules.userId, [...userIds]), activeRules(now)))
		.orderBy(asc(filterRules.createdAt), asc(filterRules.id))
		.all();
}

/**
 * Mutes new items for every user who got them and has a rule that matches. Called in the same
 * transaction that hands the items out (addItems), so the pipeline never sees them unmuted.
 */
export function muteArrivals(tx: Tx, itemIds: readonly string[], now = new Date()): number {
	if (!itemIds.length) return 0;
	const userIds = new Set<string>();
	for (const ids of chunks(itemIds)) {
		for (const row of tx
			.selectDistinct({ userId: userItems.userId })
			.from(userItems)
			.where(inArray(userItems.itemId, ids))
			.all())
			userIds.add(row.userId);
	}
	let muted = 0;
	for (const rule of rulesInEffect(tx, [...userIds], now))
		muted += applyRule(tx, rule, { itemIds }, now);
	return muted;
}

/** Mutes the items a new subscription brought (subscribe), with the user's rules. */
export function muteSourceItems(
	tx: Tx,
	userId: string,
	sourceId: string,
	now = new Date()
): number {
	let muted = 0;
	for (const rule of rulesInEffect(tx, [userId], now))
		muted += applyRule(tx, rule, { sourceId }, now);
	return muted;
}

/** Unmutes a rule's items. Returns them. */
function release(tx: Tx, ruleId: string): { userId: string; itemId: string }[] {
	return tx
		.update(userItems)
		.set({ mutedBy: null, mutedAt: null })
		.where(eq(userItems.mutedBy, ruleId))
		.returning({ userId: userItems.userId, itemId: userItems.itemId })
		.all();
}

/**
 * After a rule let items go: the user's other rules get a chance to mute them, and the rest go
 * into the AI pipeline if they arrived recently and never went through it.
 */
function settle(tx: Tx, userId: string, itemIds: readonly string[], now: Date) {
	if (!itemIds.length) return;
	for (const rule of rulesInEffect(tx, [userId], now)) applyRule(tx, rule, { itemIds }, now);
	const since = now.getTime() - REQUEUE_WITHIN_MS;
	for (const ids of chunks(itemIds)) {
		tx.run(sql`
			insert into ${itemPipeline} (user_id, item_id, status)
			select ${userItems.userId}, ${userItems.itemId}, 'queued' from ${userItems}
			where ${userItems.userId} = ${userId}
				and ${inArray(userItems.itemId, ids)}
				and ${userItems.mutedBy} is null
				and ${userItems.createdAt} >= ${since}
			on conflict do nothing`);
	}
}

function ruleRow(tx: Tx, userId: string, id: string) {
	const rule = tx
		.select()
		.from(filterRules)
		.where(and(eq(filterRules.id, id), eq(filterRules.userId, userId)))
		.get();
	if (!rule) throw new FilterError('not_found', 'No such filter rule.');
	return rule;
}

function view(tx: Tx, rule: typeof filterRules.$inferSelect, now: Date): FilterRuleView {
	const mutedCount =
		tx.select({ n: count() }).from(userItems).where(eq(userItems.mutedBy, rule.id)).get()?.n ?? 0;
	return {
		id: rule.id,
		name: rule.name,
		description: describeConditions(
			rule.conditions,
			sourceTitles(tx, rule.userId, rule.conditions)
		),
		conditions: rule.conditions,
		enabled: rule.enabled,
		expiresAt: rule.expiresAt,
		status: statusOf(rule, now),
		mutedCount,
		createdAt: rule.createdAt,
		updatedAt: rule.updatedAt
	};
}

/** The user's filter rules, newest first, with how many items each mutes. */
export function listFilterRules(db: Db, userId: string, now = new Date()): FilterRuleView[] {
	const rules = db
		.select()
		.from(filterRules)
		.where(eq(filterRules.userId, userId))
		.orderBy(desc(filterRules.createdAt), desc(filterRules.id))
		.all();
	if (!rules.length) return [];
	const counts = new Map(
		db
			.select({ ruleId: userItems.mutedBy, n: count() })
			.from(userItems)
			.where(
				inArray(
					userItems.mutedBy,
					rules.map((r) => r.id)
				)
			)
			.groupBy(userItems.mutedBy)
			.all()
			.map((row) => [row.ruleId, row.n])
	);
	const titles = sourceTitles(
		db,
		userId,
		rules.flatMap((r) => r.conditions)
	);
	return rules.map((rule) => ({
		id: rule.id,
		name: rule.name,
		description: describeConditions(rule.conditions, titles),
		conditions: rule.conditions,
		enabled: rule.enabled,
		expiresAt: rule.expiresAt,
		status: statusOf(rule, now),
		mutedCount: counts.get(rule.id) ?? 0,
		createdAt: rule.createdAt,
		updatedAt: rule.updatedAt
	}));
}

export function getFilterRule(db: Db, userId: string, id: string, now = new Date()) {
	return view(db, ruleRow(db, userId, id), now);
}

function cleanName(name: string | null | undefined): string | undefined {
	const trimmed = name?.trim().replace(/\s+/gu, ' ');
	if (!trimmed) return undefined;
	if (trimmed.length > MAX_FILTER_NAME_LENGTH)
		throw new FilterError(
			'invalid',
			`A rule's name is at most ${MAX_FILTER_NAME_LENGTH} characters.`
		);
	return trimmed;
}

/**
 * Adds a rule and mutes the items it matches at once, the existing ones included. Without a name,
 * it's named after its conditions.
 */
export function createFilterRule(
	db: Db,
	userId: string,
	input: FilterRuleInput,
	now = new Date()
): FilterRuleView {
	return db.transaction((tx) => {
		const total =
			tx.select({ n: count() }).from(filterRules).where(eq(filterRules.userId, userId)).get()?.n ??
			0;
		if (total >= MAX_FILTER_RULES)
			throw new FilterError(
				'too_many',
				`You have the most rules there can be (${MAX_FILTER_RULES}).`
			);
		const conditions = normalizeConditions(tx, userId, input.conditions);
		const name =
			cleanName(input.name) ??
			defaultName(describeConditions(conditions, sourceTitles(tx, userId, conditions)));
		const rule = tx
			.insert(filterRules)
			.values({
				userId,
				name,
				conditions,
				enabled: input.enabled ?? true,
				expiresAt: input.expiresAt ?? null,
				createdAt: now,
				updatedAt: now
			})
			.returning()
			.get();
		if (statusOf(rule, now) === 'active') applyRule(tx, rule, 'all', now);
		return view(tx, rule, now);
	}, IMMEDIATE);
}

/**
 * Changes a rule: name, conditions, on or off, expiry. Its items are matched again: some may come
 * back, others go. A rule named after its conditions is renamed with them.
 */
export function updateFilterRule(
	db: Db,
	userId: string,
	id: string,
	patch: FilterRulePatch,
	now = new Date()
): FilterRuleView {
	return db.transaction((tx) => {
		const before = ruleRow(tx, userId, id);
		const conditions = patch.conditions
			? normalizeConditions(tx, userId, patch.conditions)
			: before.conditions;
		const autoName = (c: FilterCondition[]) =>
			defaultName(describeConditions(c, sourceTitles(tx, userId, c)));
		let name = before.name;
		if (patch.name !== undefined) name = cleanName(patch.name) ?? autoName(conditions);
		else if (patch.conditions && before.name === autoName(before.conditions))
			name = autoName(conditions);
		const rule = tx
			.update(filterRules)
			.set({
				name,
				conditions,
				enabled: patch.enabled ?? before.enabled,
				expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : before.expiresAt,
				updatedAt: now
			})
			.where(eq(filterRules.id, id))
			.returning()
			.get();
		// A new name changes nothing else.
		if (patch.conditions || patch.enabled !== undefined || patch.expiresAt !== undefined) {
			const released = release(tx, id).map((row) => row.itemId);
			if (statusOf(rule, now) === 'active') applyRule(tx, rule, 'all', now);
			settle(tx, userId, released, now);
		}
		return view(tx, rule, now);
	}, IMMEDIATE);
}

/** Deletes a rule. Its items come back, unless another rule mutes them. */
export function deleteFilterRule(db: Db, userId: string, id: string, now = new Date()): void {
	db.transaction((tx) => {
		ruleRow(tx, userId, id);
		const released = release(tx, id).map((row) => row.itemId);
		tx.delete(filterRules).where(eq(filterRules.id, id)).run();
		settle(tx, userId, released, now);
	}, IMMEDIATE);
}

/**
 * Lets the items of expired rules go: the scheduler calls it every minute. Returns how many items
 * came back. The rules stay, marked expired, until the user deletes them.
 */
export function expireFilterRules(db: Db, now = new Date()): number {
	const expired = db
		.select({ id: filterRules.id, userId: filterRules.userId })
		.from(filterRules)
		.where(
			and(
				lte(filterRules.expiresAt, now),
				sql`exists (select 1 from ${userItems} where ${userItems.mutedBy} = ${filterRules.id})`
			)
		)
		.all();
	let released = 0;
	for (const rule of expired) {
		db.transaction((tx) => {
			const ids = release(tx, rule.id).map((row) => row.itemId);
			settle(tx, rule.userId, ids, now);
			released += ids.length;
		}, IMMEDIATE);
	}
	return released;
}

/**
 * What a rule would do: how many of the user's items it would hide that no other rule mutes yet,
 * and the newest of them. With `ruleId`, the items that rule mutes now count too (editing it).
 */
export function previewFilterRule(
	db: Db,
	userId: string,
	conditions: readonly FilterCondition[],
	options: { ruleId?: string; limit?: number } = {}
): FilterPreview {
	const clean = normalizeConditions(db, userId, conditions);
	const where = and(
		eq(userItems.userId, userId),
		options.ruleId
			? or(isNull(userItems.mutedBy), eq(userItems.mutedBy, options.ruleId))
			: isNull(userItems.mutedBy),
		itemMatches(clean)
	);
	const total = db.select({ n: count() }).from(userItems).where(where).get()?.n ?? 0;
	const newest = total
		? db
				.select({
					itemId: items.id,
					title: items.title,
					sourceTitle: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
					publishedAt: userItems.publishedAt
				})
				.from(userItems)
				.innerJoin(items, eq(items.id, userItems.itemId))
				.innerJoin(sources, eq(sources.id, items.sourceId))
				.leftJoin(
					subscriptions,
					and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userId))
				)
				.where(where)
				.orderBy(desc(userItems.publishedAt), desc(userItems.itemId))
				.limit(options.limit ?? 5)
				.all()
		: [];
	return { count: total, items: newest };
}
