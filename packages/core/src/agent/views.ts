// Generative UI (SI-548): views the agent shows next to the chat, built from a fixed set of
// blocks: card list, story, comparison, table, chart and keyword cloud. The agent hands over a
// JSON spec (the show_view tool), never HTML. One JSON Schema is both the tool's parameters and
// the check every spec passes before it is shown or saved, also when it is read back from
// durable.db or saved_views. Items, stories and keywords are looked up here, for the reader the
// conversation belongs to: the spec names them by ID or asks a question ("this week, by Signal,
// about AI"), and their titles, summaries and links always come from the reader's own stream.
// Only tables and charts carry the agent's own text and numbers, and the page shows them as text.
// docs/views.md
import {
	arr,
	bool,
	compile,
	int,
	lit,
	num,
	obj,
	oneOf,
	opt,
	str,
	union,
	type Static
} from '@earendil-works/pi-schema';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { keywords, savedViews, subscriptions, subscriptionTags, topics } from '../db/schema.ts';
import { getItem, stream, STREAM_SORTS, type StreamSort } from '../services/items.ts';
import { listKeywords } from '../services/keywords.ts';
import { searchItems } from '../services/search.ts';
import { listTagCounts } from '../services/tags.ts';

// --- The spec ------------------------------------------------------------------------------

/** Most blocks in a view, items in a card list, rows in a table, points in a chart. */
export const VIEW_LIMITS = {
	blocks: 6,
	items: 20,
	compare: 4,
	columns: 6,
	rows: 50,
	labels: 31,
	series: 3,
	keywords: 80,
	sinceDays: 365
} as const;

const itemId = str({
	minLength: 1,
	maxLength: 64,
	pattern: '^[\\w-]+$',
	description: 'An item ID.'
});
const blockTitle = opt(
	str({ minLength: 1, maxLength: 120, description: 'A heading for the block.' })
);
const score = (description: string) => opt(int({ minimum: 0, maximum: 100, description }));

const cardList = obj({
	type: lit('card_list'),
	title: blockTitle,
	item_ids: opt(
		arr(itemId, {
			minItems: 1,
			maxItems: VIEW_LIMITS.items,
			description: 'These items, in this order. Leave out to find items with the fields below.'
		})
	),
	about: opt(
		str({
			minLength: 1,
			maxLength: 100,
			description:
				'A topic: the keyword with this name, or else a full-text search for these words.'
		})
	),
	tag: opt(
		str({
			minLength: 1,
			maxLength: 100,
			description: 'Only items of the sources the reader tagged with this tag, by its name.'
		})
	),
	topic: opt(
		str({
			minLength: 1,
			maxLength: 100,
			description: 'Only items with a keyword in this topic, by its name.'
		})
	),
	since_days: opt(
		int({
			minimum: 1,
			maximum: VIEW_LIMITS.sinceDays,
			description: 'Only items of the last N days: 7 for "this week".'
		})
	),
	sort: opt(
		oneOf([...STREAM_SORTS], {
			description:
				'foryou (the reader’s ranking, the default), newest, signal or facts (most first), hype (least first).'
		})
	),
	min_signal: score('Only items with at least this Signal, 0–100.'),
	min_facts: score('Only items with at least these Facts, 0–100.'),
	max_hype: score('Only items with at most this Hype, 0–100.'),
	unread_only: opt(bool({ description: 'Only unread items.' })),
	limit: opt(
		int({ minimum: 1, maximum: VIEW_LIMITS.items, description: 'How many items. Default 10.' })
	)
});

const story = obj({
	type: lit('story'),
	title: blockTitle,
	item_id: str({
		minLength: 1,
		maxLength: 64,
		pattern: '^[\\w-]+$',
		description: 'An item of the story: every source that reported it is shown.'
	})
});

const comparison = obj({
	type: lit('comparison'),
	title: blockTitle,
	item_ids: arr(itemId, {
		minItems: 2,
		maxItems: VIEW_LIMITS.compare,
		description: 'The items side by side: scores, keywords, summaries.'
	})
});

const cell = union([str({ maxLength: 200 }), num()]);

const table = obj({
	type: lit('table'),
	title: blockTitle,
	columns: arr(str({ minLength: 1, maxLength: 40 }), {
		minItems: 1,
		maxItems: VIEW_LIMITS.columns
	}),
	rows: arr(arr(cell, { maxItems: VIEW_LIMITS.columns }), {
		maxItems: VIEW_LIMITS.rows,
		description: 'One cell per column: text or a number.'
	})
});

const chart = obj({
	type: lit('chart'),
	title: blockTitle,
	kind: oneOf(['bar', 'line'], { description: 'bar for categories, line for a time series.' }),
	labels: arr(str({ minLength: 1, maxLength: 40 }), {
		minItems: 1,
		maxItems: VIEW_LIMITS.labels,
		description: 'The categories or dates, along the axis.'
	}),
	series: arr(
		obj({
			name: str({ minLength: 1, maxLength: 40 }),
			values: arr(num(), {
				maxItems: VIEW_LIMITS.labels,
				description: 'One value per label.'
			})
		}),
		{ minItems: 1, maxItems: VIEW_LIMITS.series }
	),
	unit: opt(str({ minLength: 1, maxLength: 12, description: 'Such as "items" or "$".' }))
});

const keywordCloud = obj({
	type: lit('keyword_cloud'),
	title: blockTitle,
	limit: opt(
		int({
			minimum: 1,
			maximum: VIEW_LIMITS.keywords,
			description: 'How many keywords, those on most items first. Default 40.'
		})
	)
});

const block = union([cardList, story, comparison, table, chart, keywordCloud]);

/** The JSON Schema of a view: the show_view tool's parameters, and every spec's check. */
export const VIEW_SPEC_SCHEMA = obj({
	title: str({ minLength: 1, maxLength: 120, description: 'What the view shows.' }),
	blocks: arr(block, { minItems: 1, maxItems: VIEW_LIMITS.blocks })
});

export type ViewSpec = Static<typeof VIEW_SPEC_SCHEMA>;
export type ViewBlock = ViewSpec['blocks'][number];
export type ViewBlockType = ViewBlock['type'];

export const VIEW_BLOCK_TYPES = [
	'card_list',
	'story',
	'comparison',
	'table',
	'chart',
	'keyword_cloud'
] as const satisfies readonly ViewBlockType[];

const check = compile(VIEW_SPEC_SCHEMA);

/** What the schema can't say: rows as wide as the columns, a value per label, one way to pick. */
function shapeProblems(spec: ViewSpec): string[] {
	const problems: string[] = [];
	spec.blocks.forEach((b, i) => {
		const at = `/blocks/${i}`;
		if (b.type === 'card_list') {
			const query = [
				'about',
				'tag',
				'topic',
				'since_days',
				'sort',
				'min_signal',
				'min_facts',
				'max_hype',
				'unread_only'
			].filter((key) => b[key as keyof typeof b] !== undefined);
			if (b.item_ids && query.length)
				problems.push(`${at}: item_ids or ${query.join(', ')}, not both`);
		}
		if (b.type === 'table')
			b.rows.forEach((row, r) => {
				if (row.length !== b.columns.length)
					problems.push(
						`${at}/rows/${r}: ${row.length} cells, expected ${b.columns.length} (one per column)`
					);
			});
		if (b.type === 'chart')
			b.series.forEach((series, s) => {
				if (series.values.length !== b.labels.length)
					problems.push(
						`${at}/series/${s}/values: ${series.values.length} values, expected ${b.labels.length} (one per label)`
					);
				if (series.values.some((value) => !Number.isFinite(value)))
					problems.push(`${at}/series/${s}/values: numbers only`);
			});
	});
	return problems;
}

export type ViewCheck = { ok: true; spec: ViewSpec } | { ok: false; problems: string[] };

/** Checks a spec from the agent, a client, or storage. Every problem, with where it is. */
export function validateViewSpec(value: unknown): ViewCheck {
	const result = check.validate(value);
	if (!result.ok)
		return {
			ok: false,
			problems: result.errors.slice(0, 10).map((e) => `${e.path || '/'}: ${e.message}`)
		};
	const problems = shapeProblems(result.value);
	return problems.length ? { ok: false, problems } : { ok: true, spec: result.value };
}

export class ViewSpecError extends Error {
	readonly problems: string[];
	constructor(problems: string[]) {
		super(`The view isn’t valid: ${problems.join('; ')}`);
		this.name = 'ViewSpecError';
		this.problems = problems;
	}
}

/** The spec, or a ViewSpecError that lists every problem. */
export function parseViewSpec(value: unknown): ViewSpec {
	const result = validateViewSpec(value);
	if (!result.ok) throw new ViewSpecError(result.problems);
	return result.spec;
}

// --- Resolving: the reader's items for a spec ------------------------------------------------

/** An item as a view shows it: always from the reader's stream, never from the spec. */
export interface ViewCard {
	itemId: string;
	title: string;
	url: string | null;
	sourceTitle: string;
	publishedAt: Date;
	summary: string | null;
	/** 0–1, null when not scored. */
	signal: number | null;
	facts: number | null;
	hype: number | null;
	keywords: string[];
	/** It has an image or a screenshot: /api/v1/items/:id/image serves it. */
	image: boolean;
	read: boolean;
	starred: boolean;
	/** How many sources carry its story, its own included. */
	storySize: number;
}

interface CardRow {
	itemId: string;
	title: string;
	url: string | null;
	sourceTitle: string;
	publishedAt: Date;
	summary: string | null;
	excerpt?: string | null;
	signal: number | null;
	facts: number | null;
	hype: number | null;
	keywords: { name: string }[];
	imageUrl: string | null;
	screenshot: boolean;
	readAt: Date | null;
	starredAt: Date | null;
	storySize: number;
}

const toCard = (row: CardRow): ViewCard => ({
	itemId: row.itemId,
	title: row.title,
	url: row.url,
	sourceTitle: row.sourceTitle,
	publishedAt: row.publishedAt,
	summary: row.summary ?? row.excerpt ?? null,
	signal: row.signal,
	facts: row.facts,
	hype: row.hype,
	keywords: row.keywords.map((k) => k.name),
	image: Boolean(row.imageUrl || row.screenshot),
	read: row.readAt !== null,
	starred: row.starredAt !== null,
	storySize: row.storySize
});

type Titled = { title: string | null; error: string | null };

export type ResolvedBlock =
	| (Titled & {
			type: 'card_list';
			items: ViewCard[];
			/** How `about` was read: the keyword, or a full-text search. */
			matched: { keyword: string } | { search: string } | null;
	  })
	| (Titled & {
			type: 'story';
			lead: ViewCard | null;
			coverage: { itemId: string; title: string; sourceTitle: string; publishedAt: Date }[];
	  })
	| (Titled & { type: 'comparison'; items: ViewCard[] })
	| (Titled & { type: 'table'; columns: string[]; rows: (string | number)[][] })
	| (Titled & {
			type: 'chart';
			kind: 'bar' | 'line';
			labels: string[];
			series: { name: string; values: number[] }[];
			unit: string | null;
	  })
	| (Titled & {
			type: 'keyword_cloud';
			keywords: { name: string; weight: number; itemCount: number; paused: boolean }[];
	  });

export interface ResolvedView {
	title: string;
	blocks: ResolvedBlock[];
}

const DAY = 86_400_000;

/** The reader's keyword with this name, ignoring case. */
function keywordNamed(db: Db, userId: string, name: string) {
	const wanted = name.trim().toLowerCase();
	return listKeywords(db, userId, { query: wanted }).find((k) => k.name.toLowerCase() === wanted);
}

/** Cards by ID, in that order: those not in the reader's stream are left out and counted. */
function cardsById(db: Db, userId: string, ids: readonly string[]) {
	const cards: ViewCard[] = [];
	for (const id of new Set(ids)) {
		const item = getItem(db, userId, id);
		if (item) cards.push(toCard(item));
	}
	const missing = new Set(ids).size - cards.length;
	return {
		cards,
		error: missing
			? `${missing} of these items ${missing === 1 ? 'isn’t' : 'aren’t'} in your stream.`
			: null
	};
}

/** Search results sorted like the stream would sort them. "For you" keeps the best matches first. */
function bySort(sort: StreamSort) {
	const desc = (key: 'signal' | 'facts') => (a: CardRow, b: CardRow) =>
		(b[key] ?? -1) - (a[key] ?? -1) || b.publishedAt.getTime() - a.publishedAt.getTime();
	switch (sort) {
		case 'signal':
		case 'facts':
			return desc(sort);
		case 'hype':
			return (a: CardRow, b: CardRow) =>
				(a.hype ?? 2) - (b.hype ?? 2) || b.publishedAt.getTime() - a.publishedAt.getTime();
		case 'newest':
			return (a: CardRow, b: CardRow) => b.publishedAt.getTime() - a.publishedAt.getTime();
		case 'foryou':
			return undefined;
	}
}

type CardListSpec = Extract<ViewBlock, { type: 'card_list' }>;

/** The sources the reader tagged with this tag. */
function taggedSourceIds(db: Db, userId: string, tagId: string) {
	return new Set(
		db
			.select({ sourceId: subscriptions.sourceId })
			.from(subscriptionTags)
			.innerJoin(subscriptions, eq(subscriptions.id, subscriptionTags.subscriptionId))
			.where(and(eq(subscriptionTags.tagId, tagId), eq(subscriptions.userId, userId)))
			.all()
			.map((row) => row.sourceId)
	);
}

/** The reader's keywords in this topic. */
function topicKeywordIds(db: Db, userId: string, topicId: string) {
	return new Set(
		db
			.select({ id: keywords.id })
			.from(keywords)
			.where(and(eq(keywords.userId, userId), eq(keywords.topicId, topicId)))
			.all()
			.map((row) => row.id)
	);
}

function resolveCardList(db: Db, userId: string, b: CardListSpec, now: Date): ResolvedBlock {
	const title = b.title ?? null;
	if (b.item_ids) {
		const { cards, error } = cardsById(db, userId, b.item_ids);
		return { type: 'card_list', title, items: cards, matched: null, error };
	}
	const limit = b.limit ?? 10;
	const sort = b.sort ?? 'foryou';
	const since = b.since_days ? new Date(now.getTime() - b.since_days * DAY) : undefined;
	const scores = {
		minSignal: b.min_signal === undefined ? undefined : b.min_signal / 100,
		minFacts: b.min_facts === undefined ? undefined : b.min_facts / 100,
		maxHype: b.max_hype === undefined ? undefined : b.max_hype / 100
	};
	const empty = (error: string): ResolvedBlock => ({
		type: 'card_list',
		title,
		items: [],
		matched: null,
		error
	});
	const wanted = (name: string) => name.trim().toLowerCase();
	const tag = b.tag
		? listTagCounts(db, userId).find((t) => t.name.toLowerCase() === wanted(b.tag!))
		: undefined;
	if (b.tag && !tag) return empty(`You have no tag named “${b.tag}”.`);
	const topic = b.topic
		? db
				.select({ id: topics.id })
				.from(topics)
				.where(and(eq(topics.userId, userId), sql`lower(${topics.name}) = ${wanted(b.topic)}`))
				.get()
		: undefined;
	if (b.topic && !topic) return empty(`You have no topic named “${b.topic}”.`);
	const keyword = b.about ? keywordNamed(db, userId, b.about) : undefined;
	if (!b.about || keyword) {
		const rows = stream(
			db,
			userId,
			{
				sort,
				limit,
				since,
				keywordId: keyword?.id,
				tagId: tag?.id,
				topicId: topic?.id,
				scores,
				unreadOnly: b.unread_only ?? false
			},
			now
		);
		return {
			type: 'card_list',
			title,
			items: rows.map(toCard),
			matched: keyword ? { keyword: keyword.name } : null,
			error: null
		};
	}
	// No keyword by that name: the words, in the full-text index, with the stream's rules: what
	// the gate filtered out and what a filter mutes stays out.
	const tagged = tag ? taggedSourceIds(db, userId, tag.id) : undefined;
	const inTopic = topic ? topicKeywordIds(db, userId, topic.id) : undefined;
	const found = searchItems(db, userId, { query: b.about, from: since, limit: 200 }).filter(
		(r) =>
			(!tagged || tagged.has(r.sourceId)) &&
			(!inTopic || r.keywords.some((k) => inTopic.has(k.id))) &&
			(r.gate !== 'filtered' || r.alwaysShow) &&
			r.mutedBy === null &&
			(!b.unread_only || r.readAt === null) &&
			(scores.minSignal === undefined || (r.signal ?? -1) >= scores.minSignal) &&
			(scores.minFacts === undefined || (r.facts ?? -1) >= scores.minFacts) &&
			(scores.maxHype === undefined || (r.hype ?? 2) <= scores.maxHype)
	);
	const order = bySort(sort);
	if (order) found.sort(order);
	return {
		type: 'card_list',
		title,
		items: found.slice(0, limit).map(toCard),
		matched: { search: b.about },
		error: null
	};
}

function resolveBlock(db: Db, userId: string, b: ViewBlock, now: Date): ResolvedBlock {
	const title = b.title ?? null;
	switch (b.type) {
		case 'card_list':
			return resolveCardList(db, userId, b, now);
		case 'story': {
			const item = getItem(db, userId, b.item_id);
			if (!item)
				return {
					type: 'story',
					title,
					lead: null,
					coverage: [],
					error: 'That item isn’t in your stream.'
				};
			return {
				type: 'story',
				title,
				lead: toCard(item),
				coverage: [...item.alsoCoveredBy]
					.sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime())
					.map(({ itemId, title, sourceTitle, publishedAt }) => ({
						itemId,
						title,
						sourceTitle,
						publishedAt
					})),
				error: null
			};
		}
		case 'comparison': {
			const { cards, error } = cardsById(db, userId, b.item_ids);
			return { type: 'comparison', title, items: cards, error };
		}
		case 'table':
			return { type: 'table', title, columns: b.columns, rows: b.rows, error: null };
		case 'chart':
			return {
				type: 'chart',
				title,
				kind: b.kind,
				labels: b.labels,
				series: b.series,
				unit: b.unit ?? null,
				error: null
			};
		case 'keyword_cloud': {
			const keywords = listKeywords(db, userId)
				.filter((k) => k.itemCount > 0)
				.sort((a, b) => b.itemCount - a.itemCount || a.name.localeCompare(b.name))
				.slice(0, b.limit ?? 40)
				.map(({ name, weight, itemCount, paused }) => ({ name, weight, itemCount, paused }));
			return {
				type: 'keyword_cloud',
				title,
				keywords,
				error: keywords.length ? null : 'No keywords on your items yet.'
			};
		}
	}
}

/** A spec with the reader's items, stories and keywords filled in. */
export function resolveView(
	db: Db,
	userId: string,
	spec: ViewSpec,
	now: Date = new Date()
): ResolvedView {
	return { title: spec.title, blocks: spec.blocks.map((b) => resolveBlock(db, userId, b, now)) };
}

/** What a resolved view holds, for the agent: counts, never feed text. */
export function describeView(view: ResolvedView): string {
	const parts = view.blocks.map((b) => {
		switch (b.type) {
			case 'card_list': {
				const how = !b.matched
					? ''
					: 'keyword' in b.matched
						? ` with the keyword ${b.matched.keyword}`
						: ` from a full-text search (no keyword has that name)`;
				return b.items.length
					? `a card list of ${b.items.length} items${how}`
					: `an empty card list: no items matched${how}`;
			}
			case 'story':
				return b.lead ? `a story covered by ${b.coverage.length + 1} sources` : 'a missing story';
			case 'comparison':
				return `a comparison of ${b.items.length} items`;
			case 'table':
				return `a table of ${b.rows.length} rows`;
			case 'chart':
				return `a ${b.kind} chart of ${b.labels.length} points`;
			case 'keyword_cloud':
				return `a cloud of ${b.keywords.length} keywords`;
		}
	});
	const errors = view.blocks.flatMap((b) => (b.error ? [b.error] : []));
	return [`${parts.join('; ')}.`, ...errors].join(' ');
}

// --- Saved views ----------------------------------------------------------------------------

/** Most views a reader can pin. */
export const MAX_SAVED_VIEWS = 50;

export interface SavedView {
	id: string;
	title: string;
	/** Null when the stored spec no longer passes the check: the page says so. */
	spec: ViewSpec | null;
	problems: string[];
	createdAt: Date;
	updatedAt: Date;
}

export class SavedViewError extends Error {
	readonly kind: 'not_found' | 'limit';
	constructor(kind: 'not_found' | 'limit', message: string) {
		super(message);
		this.name = 'SavedViewError';
		this.kind = kind;
	}
}

const savedColumns = {
	id: savedViews.id,
	title: savedViews.title,
	spec: savedViews.spec,
	createdAt: savedViews.createdAt,
	updatedAt: savedViews.updatedAt
};

function toSaved(row: { spec: unknown } & Omit<SavedView, 'spec' | 'problems'>): SavedView {
	const result = validateViewSpec(row.spec);
	return result.ok
		? { ...row, spec: result.spec, problems: [] }
		: { ...row, spec: null, problems: result.problems };
}

/** The reader's pinned views, newest first. */
export function listSavedViews(db: Db, userId: string): SavedView[] {
	return db
		.select(savedColumns)
		.from(savedViews)
		.where(eq(savedViews.userId, userId))
		.orderBy(desc(savedViews.createdAt))
		.all()
		.map(toSaved);
}

export function getSavedView(db: Db, userId: string, id: string): SavedView | null {
	const row = db
		.select(savedColumns)
		.from(savedViews)
		.where(and(eq(savedViews.id, id), eq(savedViews.userId, userId)))
		.get();
	return row ? toSaved(row) : null;
}

const sameSpec = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Pins a view. Throws ViewSpecError for an invalid spec. Pinning the same spec again (a retry,
 * a second click) returns the view already pinned.
 */
export function saveView(
	db: Db,
	userId: string,
	input: { spec: unknown; title?: string }
): SavedView {
	const spec = parseViewSpec(input.spec);
	const title = (input.title?.trim() || spec.title).slice(0, 120);
	const existing = db
		.select(savedColumns)
		.from(savedViews)
		.where(eq(savedViews.userId, userId))
		.all();
	const same = existing.find((row) => sameSpec(row.spec, spec));
	if (same) return toSaved(same);
	if (existing.length >= MAX_SAVED_VIEWS)
		throw new SavedViewError(
			'limit',
			`You can pin at most ${MAX_SAVED_VIEWS} views. Remove one first.`
		);
	const row = db
		.insert(savedViews)
		.values({ userId, title, spec: spec as unknown as Record<string, unknown> })
		.returning(savedColumns)
		.get();
	return toSaved(row);
}

/**
 * Changes a pinned view: its title, its spec, or both (edited by hand). Throws ViewSpecError for
 * an invalid spec or an empty title. A new spec keeps the view where it is in the list.
 */
export function updateSavedView(
	db: Db,
	userId: string,
	id: string,
	patch: { title?: string; spec?: unknown }
): SavedView {
	const changes: { title?: string; spec?: Record<string, unknown>; updatedAt: Date } = {
		updatedAt: new Date()
	};
	if (patch.title !== undefined) {
		const name = patch.title.trim().slice(0, 120);
		if (!name) throw new ViewSpecError(['/title: write a title']);
		changes.title = name;
	}
	if (patch.spec !== undefined)
		changes.spec = parseViewSpec(patch.spec) as unknown as Record<string, unknown>;
	const row = db
		.update(savedViews)
		.set(changes)
		.where(and(eq(savedViews.id, id), eq(savedViews.userId, userId)))
		.returning(savedColumns)
		.get();
	if (!row) throw new SavedViewError('not_found', 'No such view.');
	return toSaved(row);
}

export function deleteSavedView(db: Db, userId: string, id: string): void {
	const deleted = db
		.delete(savedViews)
		.where(and(eq(savedViews.id, id), eq(savedViews.userId, userId)))
		.returning({ id: savedViews.id })
		.get();
	if (!deleted) throw new SavedViewError('not_found', 'No such view.');
}
