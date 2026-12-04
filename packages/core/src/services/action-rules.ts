// Rules: when a new item meets a rule's conditions, its actions run: mark as read, star, save to
// Raindrop, send to Readwise Reader or MyMind. The conditions are a filter rule's (filters.ts); where a filter rule hides an item,
// a rule does something with it. Actions aren't undone, so rules run on arriving items only.
// docs/rules.md
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import {
	actionRules,
	integrations,
	READWISE_LOCATIONS,
	itemSaves,
	items,
	RULE_ACTION_TYPES,
	sources,
	subscriptions,
	userItems,
	type FilterCondition,
	type ForwardKind,
	type IntegrationKind,
	type RuleAction,
	type RuleActionType
} from '../db/schema.ts';
import {
	describeConditions,
	FilterError,
	itemMatches,
	MAX_FILTER_NAME_LENGTH,
	normalizeConditions,
	type FilterPreview
} from './filters.ts';
import { queueForwards, queueSaves } from './forward-queue.ts';
import { cleanTags } from './raindrop.ts';

/** A database or a transaction: what the helpers below run on. */
type Tx = Pick<Db, 'select' | 'selectDistinct' | 'insert' | 'update' | 'delete' | 'run' | 'all'>;

export const MAX_ACTION_RULES = 200;

/** Large IN lists in chunks, under SQLite's limit on bound values. */
const CHUNK = 500;

export type ActionRuleStatus = 'active' | 'paused';

/** Something that keeps a rule's action from running, shown on the rule. */
export type ActionRuleWarning =
	'raindrop_not_connected' | 'readwise_not_connected' | 'mymind_not_connected';

/** The services the actions save to, and their names for messages. */
const SERVICE_ACTIONS: Record<IntegrationKind, string> = {
	raindrop: 'Raindrop',
	readwise: 'Readwise Reader',
	mymind: 'MyMind'
};

/** A rule as the settings and the API show it. */
export interface ActionRuleView {
	id: string;
	name: string;
	/** The conditions in words, such as "“svelte” in the title and from The Daily". */
	description: string;
	conditions: FilterCondition[];
	actions: RuleAction[];
	/** The actions in words: "mark as read and star". */
	actionsDescription: string;
	enabled: boolean;
	status: ActionRuleStatus;
	/** Items the rule ran on since it was made. */
	appliedCount: number;
	lastAppliedAt: Date | null;
	/** An action that can't run now, such as saving to Raindrop without a connection. */
	warnings: ActionRuleWarning[];
	createdAt: Date;
	updatedAt: Date;
}

export interface ActionRuleInput {
	/** Optional: without one, the rule is named after its actions and conditions. */
	name?: string | null;
	conditions: FilterCondition[];
	actions: RuleAction[];
	enabled?: boolean;
}

export type ActionRulePatch = Partial<ActionRuleInput>;

// Actions ----------------------------------------------------------------------------------------

interface ActionKind<T extends RuleAction> {
	/** In a sentence: "mark as read". */
	label: string;
	/** Checks and cleans the action; throws FilterError `invalid`. */
	clean(tx: Tx, userId: string, action: T): T;
	/** Runs the action on the user's items. Plain SQL: it runs inside the arrival transaction. */
	apply(tx: Tx, userId: string, itemIds: readonly string[], action: T, now: Date): void;
}

function connected(tx: Tx, userId: string, kind: IntegrationKind): boolean {
	return !!tx
		.select({ id: integrations.id })
		.from(integrations)
		.where(and(eq(integrations.userId, userId), eq(integrations.kind, kind)))
		.get();
}

/** The services the user has connected. */
function connectedServices(tx: Tx, userId: string): Set<IntegrationKind> {
	return new Set(
		tx
			.select({ kind: integrations.kind })
			.from(integrations)
			.where(eq(integrations.userId, userId))
			.all()
			.map((row) => row.kind)
	);
}

function requireConnection(tx: Tx, userId: string, kind: IntegrationKind) {
	if (!connected(tx, userId, kind))
		throw new FilterError('invalid', `Connect ${SERVICE_ACTIONS[kind]} in Settings first.`);
}

/** A rule's Readwise or MyMind send: queued like the Raindrop save, sent by the scheduler. */
function queueRuleSend(
	tx: Tx,
	userId: string,
	itemIds: readonly string[],
	kind: ForwardKind,
	target: string | undefined,
	tags: string[] | undefined,
	now: Date
) {
	if (!connected(tx, userId, kind)) return;
	queueSaves(tx, { userId, itemIds, kind, trigger: 'rule', target, tags, now });
}

/**
 * What each action does. A new action is one entry here, one in RULE_ACTION_TYPES and RuleAction
 * (schema.ts), and one in the SDK's ruleAction.
 *
 * A rule's own Readwise or MyMind action runs after its star, which may have queued the item by
 * the routing already: the rule's send replaces that queued one (queueSaves), so its location,
 * space and tags win.
 */
const ACTIONS: { [K in RuleActionType]: ActionKind<Extract<RuleAction, { type: K }>> } = {
	read: {
		label: 'mark as read',
		clean: () => ({ type: 'read' }),
		apply: (tx, userId, itemIds, _action, now) => {
			tx.update(userItems)
				.set({ readAt: now })
				.where(
					and(
						eq(userItems.userId, userId),
						inArray(userItems.itemId, [...itemIds]),
						isNull(userItems.readAt)
					)
				)
				.run();
		}
	},
	star: {
		label: 'star',
		clean: () => ({ type: 'star' }),
		apply: (tx, userId, itemIds, _action, now) => {
			tx.update(userItems)
				.set({ starredAt: now })
				.where(
					and(
						eq(userItems.userId, userId),
						inArray(userItems.itemId, [...itemIds]),
						isNull(userItems.starredAt)
					)
				)
				.run();
			// On to Readwise Reader and MyMind, as the routing says (SI-562).
			queueForwards(tx, userId, itemIds, 'star', now);
		}
	},
	raindrop: {
		label: 'save to Raindrop',
		clean: (tx, userId, action) => {
			requireConnection(tx, userId, 'raindrop');
			const clean: Extract<RuleAction, { type: 'raindrop' }> = { type: 'raindrop' };
			if (action.collectionId !== undefined && action.collectionId !== null) {
				if (!Number.isInteger(action.collectionId))
					throw new FilterError('invalid', 'Choose a Raindrop collection.');
				clean.collectionId = action.collectionId;
			}
			const tags = cleanTags(action.tags ?? []);
			if (tags.length) clean.tags = tags;
			return clean;
		},
		// Never the network here: the save is queued, and the scheduler sends it within a minute
		// (retryRaindropSaves). An item saved before keeps its save.
		apply: (tx, userId, itemIds, action, now) => {
			if (!connected(tx, userId, 'raindrop')) return;
			tx.run(sql`
				insert into ${itemSaves}
					(user_id, item_id, kind, status, collection_id, tags, attempts, next_attempt_at, created_at, updated_at)
				select ${userId}, ${items.id}, 'raindrop', 'saving', ${action.collectionId ?? null},
					${JSON.stringify(action.tags ?? [])}, 0, ${now.getTime()}, ${now.getTime()}, ${now.getTime()}
				from ${items}
				where ${inArray(items.id, [...itemIds])} and ${items.url} is not null
				on conflict do nothing`);
		}
	},
	readwise: {
		label: 'send to Readwise Reader',
		clean: (tx, userId, action) => {
			requireConnection(tx, userId, 'readwise');
			const clean: Extract<RuleAction, { type: 'readwise' }> = { type: 'readwise' };
			if (action.location !== undefined && action.location !== null) {
				if (!READWISE_LOCATIONS.includes(action.location))
					throw new FilterError('invalid', 'Choose a Readwise location.');
				clean.location = action.location;
			}
			const tags = cleanTags(action.tags ?? []);
			if (tags.length) clean.tags = tags;
			return clean;
		},
		apply: (tx, userId, itemIds, action, now) =>
			queueRuleSend(tx, userId, itemIds, 'readwise', action.location, action.tags, now)
	},
	mymind: {
		label: 'send to MyMind',
		clean: (tx, userId, action) => {
			requireConnection(tx, userId, 'mymind');
			const clean: Extract<RuleAction, { type: 'mymind' }> = { type: 'mymind' };
			const spaceId = typeof action.spaceId === 'string' ? action.spaceId.trim() : '';
			if (spaceId) clean.spaceId = spaceId.slice(0, 100);
			const tags = cleanTags(action.tags ?? []);
			if (tags.length) clean.tags = tags;
			return clean;
		},
		apply: (tx, userId, itemIds, action, now) =>
			queueRuleSend(tx, userId, itemIds, 'mymind', action.spaceId, action.tags, now)
	}
};

const kindOf = (action: RuleAction) =>
	(ACTIONS as Record<string, ActionKind<RuleAction> | undefined>)[action.type];

/** One to all of the actions, each at most once, in the order of RULE_ACTION_TYPES. */
export function normalizeActions(
	tx: Tx,
	userId: string,
	actions: readonly RuleAction[]
): RuleAction[] {
	if (!actions.length) throw new FilterError('invalid', 'Choose at least one action.');
	const seen = new Set<string>();
	const clean: RuleAction[] = [];
	for (const action of actions) {
		const kind = kindOf(action);
		if (!kind) throw new FilterError('invalid', 'Unknown action.');
		if (seen.has(action.type)) throw new FilterError('invalid', 'Each action only once.');
		seen.add(action.type);
		clean.push(kind.clean(tx, userId, action));
	}
	return clean.sort(
		(a, b) => RULE_ACTION_TYPES.indexOf(a.type) - RULE_ACTION_TYPES.indexOf(b.type)
	);
}

/** The actions in words: "mark as read and star". */
export function describeActions(actions: readonly RuleAction[]): string {
	const labels = actions.flatMap((a) => kindOf(a)?.label ?? []);
	if (labels.length < 2) return labels.join('');
	return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

/** The name a rule gets when it's given none: "Star “svelte” anywhere". */
function defaultName(actions: string, conditions: string): string {
	const name = `${actions.charAt(0).toUpperCase()}${actions.slice(1)}: ${conditions}`;
	return name.length > MAX_FILTER_NAME_LENGTH
		? `${name.slice(0, MAX_FILTER_NAME_LENGTH - 1)}…`
		: name;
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

// Running ----------------------------------------------------------------------------------------

function chunks<T>(list: readonly T[]): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
	return out;
}

/**
 * Runs the rules of every user who got these new items. Called in the transaction that hands
 * them out (addItems), right after the filter rules: a muted item runs no rule. Every rule that
 * matches runs, oldest first. A rule that fails is skipped, so it never costs the items.
 * Returns how many times a rule ran on an item.
 */
export function runRulesOnArrivals(tx: Tx, itemIds: readonly string[], now = new Date()): number {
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
	if (!userIds.size) return 0;
	const rules = tx
		.select()
		.from(actionRules)
		.where(and(inArray(actionRules.userId, [...userIds]), eq(actionRules.enabled, true)))
		.orderBy(asc(actionRules.createdAt), asc(actionRules.id))
		.all();
	let ran = 0;
	for (const rule of rules) {
		try {
			const matched: string[] = [];
			for (const ids of chunks(itemIds)) {
				for (const row of tx
					.select({ itemId: userItems.itemId })
					.from(userItems)
					.where(
						and(
							eq(userItems.userId, rule.userId),
							inArray(userItems.itemId, ids),
							isNull(userItems.mutedBy),
							itemMatches(rule.conditions)
						)
					)
					.all())
					matched.push(row.itemId);
			}
			if (!matched.length) continue;
			for (const action of rule.actions) {
				const kind = kindOf(action);
				if (!kind) continue;
				for (const ids of chunks(matched)) kind.apply(tx, rule.userId, ids, action, now);
			}
			tx.update(actionRules)
				.set({
					appliedCount: sql`${actionRules.appliedCount} + ${matched.length}`,
					lastAppliedAt: now
				})
				.where(eq(actionRules.id, rule.id))
				.run();
			ran += matched.length;
		} catch (error) {
			console.error(`rule ${rule.id} failed on arriving items:`, error);
		}
	}
	return ran;
}

// Reading and writing ----------------------------------------------------------------------------

/** The user's titles for the sources the conditions name. */
function sourceTitles(tx: Tx, userId: string, conditions: readonly FilterCondition[]) {
	const ids = conditions.flatMap((c) => (c.type === 'source' ? [c.sourceId] : []));
	if (!ids.length) return new Map<string, string>();
	return new Map(
		tx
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

type RuleRow = typeof actionRules.$inferSelect;

function toView(
	rule: RuleRow,
	titles: ReadonlyMap<string, string>,
	services: ReadonlySet<IntegrationKind>
): ActionRuleView {
	return {
		id: rule.id,
		name: rule.name,
		description: describeConditions(rule.conditions, titles),
		conditions: rule.conditions,
		actions: rule.actions,
		actionsDescription: describeActions(rule.actions),
		enabled: rule.enabled,
		status: rule.enabled ? 'active' : 'paused',
		appliedCount: rule.appliedCount,
		lastAppliedAt: rule.lastAppliedAt,
		warnings: rule.actions.flatMap((a) =>
			a.type in SERVICE_ACTIONS && !services.has(a.type as IntegrationKind)
				? [`${a.type as IntegrationKind}_not_connected` as const]
				: []
		),
		createdAt: rule.createdAt,
		updatedAt: rule.updatedAt
	};
}

function ruleRow(tx: Tx, userId: string, id: string): RuleRow {
	const rule = tx
		.select()
		.from(actionRules)
		.where(and(eq(actionRules.id, id), eq(actionRules.userId, userId)))
		.get();
	if (!rule) throw new FilterError('not_found', 'No such rule.');
	return rule;
}

const view = (tx: Tx, rule: RuleRow) =>
	toView(rule, sourceTitles(tx, rule.userId, rule.conditions), connectedServices(tx, rule.userId));

/** The user's rules, newest first. */
export function listActionRules(db: Db, userId: string): ActionRuleView[] {
	const rules = db
		.select()
		.from(actionRules)
		.where(eq(actionRules.userId, userId))
		.orderBy(desc(actionRules.createdAt), desc(actionRules.id))
		.all();
	if (!rules.length) return [];
	const titles = sourceTitles(
		db,
		userId,
		rules.flatMap((r) => r.conditions)
	);
	const services = connectedServices(db, userId);
	return rules.map((rule) => toView(rule, titles, services));
}

export function getActionRule(db: Db, userId: string, id: string): ActionRuleView {
	return view(db, ruleRow(db, userId, id));
}

/** Adds a rule. It runs on items that arrive from now on, not on the ones already there. */
export function createActionRule(
	db: Db,
	userId: string,
	input: ActionRuleInput,
	now = new Date()
): ActionRuleView {
	return db.transaction((tx) => {
		const total =
			tx.select({ n: count() }).from(actionRules).where(eq(actionRules.userId, userId)).get()?.n ??
			0;
		if (total >= MAX_ACTION_RULES)
			throw new FilterError(
				'too_many',
				`You have the most rules there can be (${MAX_ACTION_RULES}).`
			);
		const conditions = normalizeConditions(tx, userId, input.conditions);
		const actions = normalizeActions(tx, userId, input.actions);
		const name =
			cleanName(input.name) ??
			defaultName(
				describeActions(actions),
				describeConditions(conditions, sourceTitles(tx, userId, conditions))
			);
		const rule = tx
			.insert(actionRules)
			.values({
				userId,
				name,
				conditions,
				actions,
				enabled: input.enabled ?? true,
				createdAt: now,
				updatedAt: now
			})
			.returning()
			.get();
		return view(tx, rule);
	}, IMMEDIATE);
}

/**
 * Changes a rule: name, conditions, actions, on or off. Items it already ran on keep what it did.
 * A rule named after its actions and conditions is renamed with them.
 */
export function updateActionRule(
	db: Db,
	userId: string,
	id: string,
	patch: ActionRulePatch,
	now = new Date()
): ActionRuleView {
	return db.transaction((tx) => {
		const before = ruleRow(tx, userId, id);
		const conditions = patch.conditions
			? normalizeConditions(tx, userId, patch.conditions)
			: before.conditions;
		const enabled = patch.enabled ?? before.enabled;
		// Checked again when turned on: a service may have been disconnected since.
		const actions =
			patch.actions || (patch.enabled && !before.enabled)
				? normalizeActions(tx, userId, patch.actions ?? before.actions)
				: before.actions;
		const autoName = (c: FilterCondition[], a: RuleAction[]) =>
			defaultName(describeActions(a), describeConditions(c, sourceTitles(tx, userId, c)));
		let name = before.name;
		if (patch.name !== undefined) name = cleanName(patch.name) ?? autoName(conditions, actions);
		else if (
			(patch.conditions || patch.actions) &&
			before.name === autoName(before.conditions, before.actions)
		)
			name = autoName(conditions, actions);
		const rule = tx
			.update(actionRules)
			.set({ name, conditions, actions, enabled, updatedAt: now })
			.where(eq(actionRules.id, id))
			.returning()
			.get();
		return view(tx, rule);
	}, IMMEDIATE);
}

/** Deletes a rule. Items it ran on keep what it did. */
export function deleteActionRule(db: Db, userId: string, id: string): void {
	db.transaction((tx) => {
		ruleRow(tx, userId, id);
		tx.delete(actionRules).where(eq(actionRules.id, id)).run();
	}, IMMEDIATE);
}

/**
 * Which of the user's items the conditions match now, muted ones left out: "would have matched
 * 23 items". Changes nothing; a rule runs on new items only.
 */
export function previewActionRule(
	db: Db,
	userId: string,
	conditions: readonly FilterCondition[],
	options: { limit?: number } = {}
): FilterPreview {
	const clean = normalizeConditions(db, userId, conditions);
	const where = and(eq(userItems.userId, userId), isNull(userItems.mutedBy), itemMatches(clean));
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
