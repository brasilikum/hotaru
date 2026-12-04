import {
	and,
	count,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	notInArray,
	or,
	sql
} from 'drizzle-orm';
import type { SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { streamEvents } from '../events.ts';
import { CHECK_APPLIES_THRESHOLD, type CheckAnswer } from './checks.ts';
import { runRulesOnArrivals } from './action-rules.ts';
import { queueForwards } from './forward-queue.ts';
import { fetchedGuid, holdsCarriedCopy } from './carried.ts';
import { muteArrivals } from './filters.ts';
import { hiddenVideoKinds, readingPreferences } from './preferences.ts';
import { researchBadge, researchFactsAdjustment, researchOf } from './research.ts';
import { itemSummary, summaryColumn } from './summaries.ts';
import {
	alsoCoveredBy,
	storyFollowed,
	storyIdColumn,
	storyLead,
	storyNew,
	storySize
} from './stories.ts';
import {
	rankBreakdown,
	rankingSettings,
	rankKey,
	type RankBreakdown,
	type RankingSettings
} from './ranking.ts';
import {
	checkAnswers,
	checks,
	filterRules,
	itemKeywords,
	items,
	itemSaves,
	keywords,
	sources,
	subscriptions,
	subscriptionTags,
	userItems,
	ITEM_LABELS,
	type IntegrationKind,
	type ItemLabel,
	type ItemMedia,
	type SaveStatus,
	type VideoKind,
	type VoteReason
} from '../db/schema.ts';

export interface NewItem {
	guid: string;
	url?: string | null;
	title: string;
	author?: string | null;
	excerpt?: string | null;
	content?: string | null;
	imageUrl?: string | null;
	media?: ItemMedia[] | null;
	publishedAt: Date;
	/** The source gives no date; `publishedAt` is the fetch time. */
	undated?: boolean;
	/** YouTube items: a regular video, a Short, or a live stream (feeds/youtube.ts). */
	videoKind?: VideoKind | null;
	/** `content` is the article extracted from the page (SI-568). */
	contentExtractedAt?: Date | null;
	/** Why extracting the article failed. */
	extractionError?: string | null;
}

/**
 * Stores fetched items of a source and hands each new one to every subscriber (user_items).
 * Items already stored (same source and guid) are skipped, so a refetch is harmless.
 * Returns the number of new items.
 */
export function addItems(db: Db, sourceId: string, newItems: NewItem[]): number {
	if (!newItems.length) return 0;
	const added = db.transaction((tx) => {
		let added = 0;
		let newest: Date | undefined;
		const arrived: string[] = [];
		for (const fetched of newItems) {
			// Only carryItems() writes carried copies (carried.ts); nothing that arrives does.
			const item = { ...fetched, guid: fetchedGuid(fetched.guid) };
			const inserted = tx
				.insert(items)
				.values({ ...item, sourceId })
				.onConflictDoNothing()
				.returning({ id: items.id, publishedAt: items.publishedAt })
				.get();
			if (!inserted) continue;
			added++;
			arrived.push(inserted.id);
			if (!newest || inserted.publishedAt > newest) newest = inserted.publishedAt;
			tx.run(sql`
				insert into ${userItems} (user_id, item_id, published_at)
				select ${subscriptions.userId}, ${inserted.id}, ${inserted.publishedAt.getTime()}
				from ${subscriptions} where ${subscriptions.sourceId} = ${sourceId}
					and not ${holdsCarriedCopy(sql`${subscriptions.userId}`, sourceId, item.guid, item.url ?? null)}
				on conflict do nothing
			`);
		}
		// Filter rules (SI-554) mute what they match before the pipeline sees it.
		muteArrivals(tx, arrived);
		// Then rules run their actions on what's left: mark as read, star, save (docs/rules.md).
		runRulesOnArrivals(tx, arrived);
		if (newest) {
			tx.update(sources)
				.set({ lastItemAt: sql`max(coalesce(${sources.lastItemAt}, 0), ${newest.getTime()})` })
				.where(eq(sources.id, sourceId))
				.run();
		}
		return { count: added, arrived };
	}, IMMEDIATE);
	if (added.count) announce(db, sourceId, added.count, added.arrived);
	return added.count;
}

/**
 * Tells the open pages of every subscriber that new items arrived (live updates, SI-528), and the
 * push notifications when no pipeline runs (SI-583).
 */
function announce(db: Db, sourceId: string, count: number, itemIds: string[]) {
	if (!streamEvents.listenerCount('items')) return;
	const subscribers = db
		.select({ userId: subscriptions.userId })
		.from(subscriptions)
		.where(and(eq(subscriptions.sourceId, sourceId), eq(subscriptions.paused, false)))
		.all();
	for (const { userId } of subscribers) streamEvents.emit('items', { userId, count, itemIds });
}

/** Position in the stream: the last entry of the previous page. */
export interface StreamCursor {
	publishedAt: Date;
	itemId: string;
	/** In a stream sorted by a score: the entry's sort key (scoreKey()). */
	score?: number;
}

/**
 * The stream's order: newest first; by a score, best first (SI-541): most Signal, most Facts,
 * least Hype, unscored items last; or "For you" (SI-542), by the user's ranking
 * (ranking.ts). Newest first among equals.
 */
export const STREAM_SORTS = ['newest', 'foryou', 'signal', 'facts', 'hype'] as const;
export type StreamSort = (typeof STREAM_SORTS)[number];

/**
 * The sorts by one of the user's own checks (SI-567), the one in `scores.check`: highest value
 * first, or lowest. Items without an answer, or where the check doesn't apply, come last.
 */
export const CHECK_SORTS = ['check_high', 'check_low'] as const;
export type CheckSort = (typeof CHECK_SORTS)[number];

/**
 * Only items whose answer to one of the user's checks (SI-567) is in these bounds: a value from
 * `min` to `max` (0–1), or a choice's option. Items without an answer, or where the check
 * doesn't apply, are left out by any bound. Without a bound, it only names the check to sort by.
 */
export interface CheckFilter {
	checkId: string;
	min?: number;
	max?: number;
	/** A choice's option, by index. */
	choice?: number;
}

/**
 * Only items with scores in these bounds (0–1). An item without scores (not judged yet, or
 * nothing to judge) is left out by any bound.
 */
export interface ScoreFilter {
	minSignal?: number;
	minFacts?: number;
	maxHype?: number;
	/** A bound on one of the user's own checks (SI-567). docs/checks.md */
	check?: CheckFilter;
}

/**
 * The stream's filters that also apply to its counts, "mark all as read" and the "new items"
 * pill: a tag, a keyword, and bounds on the scores.
 */
export interface StreamFilter {
	/** Only items of the sources the user tagged with this tag. */
	tagId?: string;
	/** Only items with this keyword (SI-537). */
	keywordId?: string;
	/** Only items with a keyword in this topic (SI-552). */
	topicId?: string;
	scores?: ScoreFilter;
}

export interface StreamOptions extends StreamFilter {
	limit?: number;
	after?: StreamCursor;
	unreadOnly?: boolean;
	starredOnly?: boolean;
	/** Newest first (the default), by a score (SI-541), or by the check in `scores.check` (SI-567). */
	sort?: StreamSort | CheckSort;
	/**
	 * Only the items the gate filtered out (SI-539), which the stream otherwise leaves out. Items
	 * of sources marked "always show" are never filtered.
	 */
	filteredOnly?: boolean;
	/** For the "For you" sort: the user's ranking settings, read from the database if left out. */
	ranking?: RankingSettings;
	/** Only items published at or after this time (SI-548: "this week's top items"). */
	since?: Date;
}

/** Bounds on the gate's scores (SI-541). Unscored items fail every bound. */
function scoreBounds(filter: ScoreFilter | undefined) {
	if (!filter) return undefined;
	return and(
		filter.minSignal !== undefined ? gte(userItems.signal, filter.minSignal) : undefined,
		filter.minFacts !== undefined ? gte(userItems.facts, filter.minFacts) : undefined,
		filter.maxHype !== undefined ? lte(userItems.hype, filter.maxHype) : undefined,
		checkBound(filter.check)
	);
}

/** The user's answer to a check, where the check applies: one key lookup per row. */
const appliedAnswer = (checkId: string, rest = sql``) =>
	sql`from ${checkAnswers} where ${checkAnswers.userId} = ${userItems.userId} and ${checkAnswers.itemId} = ${userItems.itemId} and ${checkAnswers.checkId} = ${checkId} and (${checkAnswers.applies} is null or ${checkAnswers.applies} >= ${CHECK_APPLIES_THRESHOLD})${rest}`;

/** A bound on a check (SI-567). Items without an answer fail it. */
function checkBound(filter: CheckFilter | undefined) {
	if (!filter) return undefined;
	const { checkId, min, max, choice } = filter;
	if (min === undefined && max === undefined && choice === undefined) return undefined;
	const rest = sql.join(
		[
			min !== undefined ? sql` and ${checkAnswers.value} >= ${min}` : undefined,
			max !== undefined ? sql` and ${checkAnswers.value} <= ${max}` : undefined,
			choice !== undefined ? sql` and ${checkAnswers.choice} = ${choice}` : undefined
		].filter((part) => part !== undefined)
	);
	return sql`exists (select 1 ${appliedAnswer(checkId, rest)})`;
}

/**
 * The key a check sort orders by, descending, like scoreKey(): the answer in thousandths,
 * negated for `check_low`. Items without an applying answer get a key below every answer.
 */
export function checkKey(sort: CheckSort, checkId: string) {
	const value = sql`(select ${checkAnswers.value} ${appliedAnswer(checkId)})`;
	return sort === 'check_low'
		? sql<number>`cast(round(-coalesce(${value}, 2) * 1000) as integer)`
		: sql<number>`cast(round(coalesce(${value}, -1) * 1000) as integer)`;
}

export const isCheckSort = (sort: string | undefined): sort is CheckSort =>
	(CHECK_SORTS as readonly string[]).includes(sort ?? '');

/** The sorts by one of the gate's scores. */
export type ScoreSort = Exclude<StreamSort, 'newest' | 'foryou'>;

/**
 * The key a score sort orders by, descending: the score in thousandths (jev's answers are
 * rounded to three places), negated for Hype so the least comes first. Unscored items get a
 * key below every score. An integer, so a cursor holds it exactly.
 */
export function scoreKey(sort: ScoreSort) {
	if (sort === 'hype')
		return sql<number>`cast(round(-coalesce(${userItems.hype}, 2) * 1000) as integer)`;
	const column = sort === 'signal' ? userItems.signal : userItems.facts;
	return sql<number>`cast(round(coalesce(${column}, -1) * 1000) as integer)`;
}

/**
 * For queries that join the user's subscriptions: only items of sources with the tag. The tag
 * belongs to the user, because subscription_tags links it to their own subscription.
 */
const taggedSubscription = (tagId: string | undefined) =>
	tagId
		? sql`exists (select 1 from ${subscriptionTags} where ${subscriptionTags.subscriptionId} = ${subscriptions.id} and ${subscriptionTags.tagId} = ${tagId})`
		: undefined;

/**
 * Only the user's items with the keyword (SI-537): one key lookup in item_keywords per row, so
 * the stream still walks its own index. Works with or without a join to subscriptions.
 */
const withKeyword = (keywordId: string | undefined) =>
	keywordId
		? sql`exists (select 1 from ${itemKeywords} where ${itemKeywords.userId} = ${userItems.userId} and ${itemKeywords.itemId} = ${userItems.itemId} and ${itemKeywords.keywordId} = ${keywordId})`
		: undefined;

/**
 * Only the user's items with a keyword in the topic (SI-552): the item's few keywords in
 * item_keywords, each a key lookup in keywords. The topic belongs to the user, because their
 * own keywords point to it.
 */
const withTopic = (topicId: string | undefined) =>
	topicId
		? sql`exists (select 1 from ${itemKeywords} inner join ${keywords} on ${keywords.id} = ${itemKeywords.keywordId} where ${itemKeywords.userId} = ${userItems.userId} and ${itemKeywords.itemId} = ${userItems.itemId} and ${keywords.topicId} = ${topicId})`
		: undefined;

/** A keyword on a stream entry (SI-537). */
export interface StreamKeyword {
	id: string;
	name: string;
	weight: number;
	paused: boolean;
}

/**
 * The keywords of the user's item (SI-537), most wanted first: one key range in item_keywords
 * per row. Sorted here rather than in SQL, so the stream's plan has no sort of its own.
 */
const keywordsColumn = sql<
	string | null
>`(select json_group_array(json_object('id', ${keywords.id}, 'name', ${keywords.name}, 'weight', ${keywords.weight}, 'paused', ${keywords.paused})) from ${itemKeywords} inner join ${keywords} on ${keywords.id} = ${itemKeywords.keywordId} where ${itemKeywords.userId} = ${userItems.userId} and ${itemKeywords.itemId} = ${userItems.itemId})`.mapWith(
	(value: string | null): StreamKeyword[] =>
		((value ? JSON.parse(value) : []) as (Omit<StreamKeyword, 'paused'> & { paused: number })[])
			.map((k) => ({ ...k, paused: Boolean(k.paused) }))
			.sort(
				(a, b) => b.weight - a.weight || a.name.toLowerCase().localeCompare(b.name.toLowerCase())
			)
);

/**
 * The answers to the user's checks that are turned on (SI-567), in the checks' order: one key
 * range in check_answers per row. Sorted here, like the keywords.
 */
const checksColumn = sql<
	string | null
>`(select json_group_array(json_object('checkId', ${checkAnswers.checkId}, 'applies', ${checkAnswers.applies}, 'value', ${checkAnswers.value}, 'choice', ${checkAnswers.choice}, 'position', ${checks.position})) from ${checkAnswers} inner join ${checks} on ${checks.id} = ${checkAnswers.checkId} where ${checkAnswers.userId} = ${userItems.userId} and ${checkAnswers.itemId} = ${userItems.itemId} and ${checks.enabled} = 1)`.mapWith(
	(value: string | null): CheckAnswer[] =>
		((value ? JSON.parse(value) : []) as (CheckAnswer & { position: number })[])
			.sort((a, b) => a.position - b.position)
			.map(({ position, ...answer }) => {
				void position;
				return answer;
			})
);

/** For updates without a join to subscriptions: only the user's items of sources with the tag. */
function taggedItems(db: Db, userId: string, tagId: string | undefined) {
	return tagId
		? inArray(
				userItems.itemId,
				db
					.select({ id: items.id })
					.from(items)
					.innerJoin(
						subscriptions,
						and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userId))
					)
					.innerJoin(subscriptionTags, eq(subscriptionTags.subscriptionId, subscriptions.id))
					.where(eq(subscriptionTags.tagId, tagId))
			)
		: undefined;
}

/**
 * For queries that join the user's subscriptions: leaves out the items the gate filtered out
 * (SI-539), unless their source is marked "always show", and the items a filter rule mutes
 * (SI-554). Items not judged yet are shown.
 */
const passedGate = sql`(${userItems.gate} is not 'filtered' or ${subscriptions.alwaysShow} = 1) and ${userItems.mutedBy} is null`;

/** The opposite of passedGate's gate part: the Filtered view. Muted items stay out of it too. */
const filteredByGate = and(
	eq(userItems.gate, 'filtered'),
	eq(subscriptions.alwaysShow, false),
	isNull(userItems.mutedBy)
);

/** For updates without a join to subscriptions: leaves out what the gate filtered out or muted. */
const passedGateItems = (userId: string) =>
	sql`(${userItems.gate} is not 'filtered' or exists (select 1 from ${items} inner join ${subscriptions} on ${subscriptions.sourceId} = ${items.sourceId} and ${subscriptions.userId} = ${userId} where ${items.id} = ${userItems.itemId} and ${subscriptions.alwaysShow} = 1)) and ${userItems.mutedBy} is null`;

/**
 * The user's items, newest first, from sources they follow and haven't paused.
 * Served by the user_items_stream_idx index (user_id, published_at, item_id).
 */
export function stream(
	db: Db,
	userId: string,
	options: StreamOptions = {},
	now: Date = new Date()
): (StreamRow & { rank?: RankBreakdown })[] {
	if (options.sort !== 'foryou') return streamQuery(db, userId, options).all();
	// "For you": each entry says why it's there (SI-542).
	const ranking = options.ranking ?? rankingSettings(db, userId);
	return streamQuery(db, userId, { ...options, ranking })
		.all()
		.map((entry) => ({ ...entry, rank: rankBreakdown(entry, ranking, now) }));
}

/** A row of streamQuery(). */
type StreamRow = ReturnType<ReturnType<typeof streamQuery>['all']>[number];

/** One entry of stream(). */
export type StreamItem = ReturnType<typeof stream>[number];

/**
 * The cursor after a stream entry, for the next page. In a stream sorted by a score or for you,
 * it holds the entry's sort key too, as SQL computed it.
 */
export function cursorAfter(
	entry: { publishedAt: Date; itemId: string; sortKey?: number | null },
	sort: StreamSort | CheckSort = 'newest'
): StreamCursor {
	const cursor: StreamCursor = { publishedAt: entry.publishedAt, itemId: entry.itemId };
	if (sort !== 'newest') {
		if (entry.sortKey === null || entry.sortKey === undefined)
			throw new Error('The entry has no sort key: it comes from a stream in another order.');
		cursor.score = entry.sortKey;
	}
	return cursor;
}

/**
 * Stream entries without their sort key, for the API and the page: the cursor carries it, and it
 * means nothing on its own.
 */
export function withoutSortKey<T extends { sortKey?: unknown }>(
	entries: T[]
): Omit<T, 'sortKey'>[] {
	return entries.map(({ sortKey, ...entry }) => {
		void sortKey;
		return entry;
	});
}

/**
 * Encodes a stream position for URLs and the API: "<publishedAt ms>_<itemId>", and in a stream
 * sorted by a score "<key>:<publishedAt ms>_<itemId>".
 */
export function encodeCursor(cursor: StreamCursor): string {
	const position = `${cursor.publishedAt.getTime()}_${cursor.itemId}`;
	return cursor.score === undefined ? position : `${cursor.score}:${position}`;
}

/** The opposite of encodeCursor(). Undefined for anything malformed. */
export function decodeCursor(value: string | null | undefined): StreamCursor | undefined {
	// The key: a score in thousandths (5 digits), or a rank, which grows by 1,000 per half-life.
	const match = /^(?:(-?\d{1,12}):)?(\d{1,15})_([\w-]{1,64})$/.exec(value ?? '');
	if (!match) return undefined;
	const cursor: StreamCursor = { publishedAt: new Date(Number(match[2])), itemId: match[3]! };
	if (match[1] !== undefined) cursor.score = Number(match[1]);
	return cursor;
}

/** Items at or after (older than or equal to) the cursor, in stream order. */
const atOrAfter = (cursor: StreamCursor) =>
	or(
		lt(userItems.publishedAt, cursor.publishedAt),
		and(eq(userItems.publishedAt, cursor.publishedAt), lte(userItems.itemId, cursor.itemId))
	);

/** The status of the user's save of the item to a service: one primary-key lookup per row. */
function saveStatusColumn(kind: IntegrationKind) {
	return sql<SaveStatus | null>`(select ${itemSaves.status} from ${itemSaves} where ${itemSaves.userId} = ${userItems.userId} and ${itemSaves.itemId} = ${userItems.itemId} and ${itemSaves.kind} = ${kind})`;
}

/** The columns every stream entry has. Also search results' (search.ts). */
export const streamColumns = {
	itemId: items.id,
	title: items.title,
	url: items.url,
	author: items.author,
	excerpt: items.excerpt,
	imageUrl: items.imageUrl,
	/** A screenshot of the page stands in for the image (SI-543): the card loads it like one. */
	screenshot: sql<boolean>`${items.screenshotAt} is not null`.mapWith(Boolean),
	media: items.media,
	publishedAt: userItems.publishedAt,
	undated: items.undated,
	videoKind: items.videoKind,
	/** Words of the extracted text (SI-535), for the reading time. Null until extracted. */
	wordCount: items.wordCount,
	sourceId: sources.id,
	sourceSiteUrl: sources.siteUrl,
	sourceTitle: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
	sourceType: sources.type,
	/**
	 * How much the user weighs the source (SI-538), 1 neutral. 1 too when they no longer follow it
	 * (the reader's left join).
	 */
	sourceWeight: sql<number>`coalesce(${subscriptions.weight}, 1)`.mapWith(Number),
	readAt: userItems.readAt,
	starredAt: userItems.starredAt,
	vote: userItems.vote,
	voteReason: userItems.voteReason,
	/** Your own Signal / Facts / Hype labels (SI-545). docs/labels.md */
	labels: userItems.labels,
	/** When you last labeled the item; null without labels. */
	labeledAt: userItems.labeledAt,
	/** The gate's verdict (SI-539): null until judged. docs/gate.md */
	gate: userItems.gate,
	gateReason: userItems.gateReason,
	/** jev's worth, 0–1, when it judged the item. */
	worth: userItems.worth,
	/** jev's Signal, Facts and Hype, 0–1 (SI-541). Null when nothing was scored. */
	signal: userItems.signal,
	facts: userItems.facts,
	hype: userItems.hype,
	/** The AI summary (SI-536), in the user's language when there is one. docs/summaries.md */
	summary: summaryColumn,
	/** The item's keywords (SI-537), most wanted first. docs/keywords.md */
	keywords: keywordsColumn,
	/** The answers to the user's own checks that are turned on (SI-567), in their order. docs/checks.md */
	checks: checksColumn,
	/**
	 * How many sources the user follows carry the item's story (SI-540), the item's own included:
	 * 1 for an item in no story. docs/dedupe.md
	 */
	storySize: sql<number>`${storySize}`.mapWith(Number),
	/** The story's other items the user can see, oldest first: "also covered by". */
	alsoCoveredBy,
	/** The item's story, for its timeline (SI-553). Null in no story, or split from it. */
	storyId: storyIdColumn,
	/** You follow the item's story (SI-553). docs/stories.md */
	storyFollowed,
	/** Of a followed story: its items that joined since you last looked at it. 0 otherwise. */
	storyNew,
	/** The claim check of the item or its story (SI-551), as counts. Null: none. docs/research.md */
	research: researchBadge,
	/** Its Facts adjustment, for the rank's breakdown. */
	researchAdjustment: sql<number>`${researchFactsAdjustment}`.mapWith(Number),
	/** The user split the item from its story: it's its own card. */
	storySplit: userItems.storySplit,
	/** The source skips the gate: its items are never filtered out. */
	alwaysShow: sql<boolean>`coalesce(${subscriptions.alwaysShow}, 0) = 1`.mapWith(Boolean),
	/** The filter rule that mutes the item (SI-554), for search: null in the stream. */
	mutedBy: userItems.mutedBy,
	/** That rule's name. */
	mutedByName: sql<
		string | null
	>`(select ${filterRules.name} from ${filterRules} where ${filterRules.id} = ${userItems.mutedBy})`,
	/** Whether the user saved the item to Raindrop (SI-531): one primary-key lookup per row. */
	raindropStatus: saveStatusColumn('raindrop'),
	/** Whether it went to Readwise Reader (SI-562): sent by hand, by a rule, or by the routing. */
	readwiseStatus: saveStatusColumn('readwise'),
	/** Whether it went to MyMind (SI-562). */
	mymindStatus: saveStatusColumn('mymind')
};

/**
 * Leaves out the kinds of YouTube video the user hides (Shorts, live streams). Applies to the
 * stream and its counts; the Starred view shows every starred item.
 */
function visibleVideos(db: Db, userId: string) {
	const hidden = hiddenVideoKinds(readingPreferences(db, userId));
	return hidden.length
		? or(isNull(items.videoKind), notInArray(items.videoKind, hidden))
		: undefined;
}

/** For updates without a join to items: leaves out the items of the kinds the user hides. */
function hiddenItems(db: Db, userId: string) {
	const hidden = hiddenVideoKinds(readingPreferences(db, userId));
	return hidden.length
		? notInArray(
				userItems.itemId,
				db.select({ id: items.id }).from(items).where(inArray(items.videoKind, hidden))
			)
		: undefined;
}

/** The query behind stream(), for its query-plan test. */
export function streamQuery(db: Db, userId: string, options: StreamOptions = {}) {
	const {
		limit = 50,
		after,
		unreadOnly = false,
		starredOnly = false,
		tagId,
		keywordId,
		topicId,
		scores,
		filteredOnly = false,
		sort = 'newest',
		since
	} = options;
	if (isCheckSort(sort) && !scores?.check)
		throw new Error('A sort by a check needs the check, in scores.check.');
	const key =
		sort === 'newest'
			? undefined
			: sort === 'foryou'
				? rankKey(options.ranking ?? rankingSettings(db, userId))
				: isCheckSort(sort)
					? checkKey(sort, scores!.check!.checkId)
					: scoreKey(sort);
	const byDate = after
		? or(
				lt(userItems.publishedAt, after.publishedAt),
				and(eq(userItems.publishedAt, after.publishedAt), lt(userItems.itemId, after.itemId))
			)
		: undefined;
	if (after && (after.score === undefined) !== (key === undefined))
		throw new Error('The cursor belongs to a stream in another order.');
	// A score sort pages by its key first.
	const position =
		key && after
			? or(sql`${key} < ${after.score}`, and(sql`${key} = ${after.score}`, byDate))
			: byDate;

	return db
		.select({
			...streamColumns,
			/** The order's key, in a stream sorted by a score or for you; the cursor holds it. */
			sortKey: key ?? sql<null>`null`
		})
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.innerJoin(
			subscriptions,
			and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
		)
		.where(
			and(
				eq(userItems.userId, userId),
				eq(subscriptions.paused, false),
				position,
				since ? gte(userItems.publishedAt, since) : undefined,
				unreadOnly ? isNull(userItems.readAt) : undefined,
				starredOnly ? isNotNull(userItems.starredAt) : undefined,
				// A story shows once (SI-540); the Filtered view lists every item.
				filteredOnly ? filteredByGate : and(passedGate, storyLead),
				taggedSubscription(tagId),
				withKeyword(keywordId),
				withTopic(topicId),
				scoreBounds(scores),
				visibleVideos(db, userId)
			)
		)
		.orderBy(...(key ? [desc(key)] : []), desc(userItems.publishedAt), desc(userItems.itemId))
		.limit(limit);
}

/** Position in the Starred view: the last entry of the previous page. */
export interface StarredCursor {
	starredAt: Date;
	itemId: string;
}

/**
 * The user's starred items, most recently starred first (SI-529). Unlike stream(), it keeps items
 * of paused and unfollowed sources: a star is the user's own choice to keep an item. Served by
 * user_items_starred_idx (user_id, starred_at, item_id).
 */
export function starred(
	db: Db,
	userId: string,
	options: { limit?: number; after?: StarredCursor } = {}
) {
	return starredQuery(db, userId, options).all();
}

/** The query behind starred(), for its query-plan test. */
export function starredQuery(
	db: Db,
	userId: string,
	options: { limit?: number; after?: StarredCursor } = {}
) {
	const { limit = 50, after } = options;
	const position = after
		? or(
				lt(userItems.starredAt, after.starredAt),
				and(eq(userItems.starredAt, after.starredAt), lt(userItems.itemId, after.itemId))
			)
		: undefined;

	return (
		db
			.select(streamColumns)
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.innerJoin(sources, eq(sources.id, items.sourceId))
			// A left join: starred items stay after their source is unfollowed.
			.leftJoin(
				subscriptions,
				and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
			)
			.where(and(eq(userItems.userId, userId), isNotNull(userItems.starredAt), position))
			.orderBy(desc(userItems.starredAt), desc(userItems.itemId))
			.limit(limit)
	);
}

/** Encodes a Starred view position: "<starredAt ms>_<itemId>", the stream cursor's format. */
export function encodeStarredCursor(entry: { starredAt: Date | null; itemId: string }): string {
	return encodeCursor({ publishedAt: entry.starredAt ?? new Date(0), itemId: entry.itemId });
}

/** The opposite of encodeStarredCursor(). Undefined for anything malformed. */
export function decodeStarredCursor(value: string | null | undefined): StarredCursor | undefined {
	const cursor = decodeCursor(value);
	return cursor && { starredAt: cursor.publishedAt, itemId: cursor.itemId };
}

/** How many items the user has starred, from any source. */
export function starredCount(db: Db, userId: string): number {
	return (
		db
			.select({ n: count() })
			.from(userItems)
			.where(and(eq(userItems.userId, userId), isNotNull(userItems.starredAt)))
			.get()?.n ?? 0
	);
}

export interface ItemStatePatch {
	read?: boolean;
	/**
	 * The user opened the item (SI-555): records the first time, and marks it read unless `read`
	 * says otherwise. Scrolling past an item is `read` only.
	 */
	opened?: true;
	starred?: boolean;
	/** 1 more of this, -1 less of this, 0 takes the vote back (SI-544). */
	vote?: -1 | 0 | 1;
	/** Why less of this: kept only on a downvote, sent with it or after it. Null clears it. */
	voteReason?: VoteReason | null;
	/**
	 * The user's Signal / Facts / Hype labels (SI-545), replacing the ones they had. An empty list
	 * takes the labels back.
	 */
	labels?: ItemLabel[];
	/** Split the item from its story (SI-540), or put it back. */
	storySplit?: boolean;
}

/** Changes the user's state of an item. Returns false if the item isn't in their stream. */
export function updateItemState(
	db: Db,
	userId: string,
	itemId: string,
	patch: ItemStatePatch,
	now: Date = new Date()
): boolean {
	const set: SQLiteUpdateSetSource<typeof userItems> = {};
	if (patch.read !== undefined) set.readAt = patch.read ? now : null;
	if (patch.opened) {
		set.openedAt = sql`coalesce(${userItems.openedAt}, ${now.getTime()})`;
		if (patch.read === undefined) set.readAt = sql`coalesce(${userItems.readAt}, ${now.getTime()})`;
	}
	// Starring again keeps the first star's time, so the starred feed doesn't repeat the item as new.
	if (patch.starred !== undefined) {
		set.starredAt = patch.starred ? sql`coalesce(${userItems.starredAt}, ${now.getTime()})` : null;
	}
	if (patch.vote !== undefined) {
		set.vote = patch.vote;
		set.votedAt = patch.vote === 0 ? null : now;
		// A reason belongs to a downvote; any other vote drops it.
		set.voteReason = patch.vote === -1 ? (patch.voteReason ?? null) : null;
	} else if (patch.voteReason !== undefined) {
		// A reason sent after the downvote, which is still there.
		set.voteReason = sql`case when ${userItems.vote} = -1 then ${patch.voteReason} else null end`;
	}
	if (patch.labels !== undefined) {
		// Known labels, each once, in a fixed order (SI-545). No labels: not labeled.
		const labels = ITEM_LABELS.filter((label) => patch.labels!.includes(label));
		set.labels = labels;
		set.labeledAt = labels.length ? now : null;
	}
	if (patch.storySplit !== undefined) set.storySplit = patch.storySplit;
	if (!Object.keys(set).length) return false;

	return db.transaction((tx) => {
		const result = tx
			.update(userItems)
			.set(set)
			.where(and(eq(userItems.userId, userId), eq(userItems.itemId, itemId)))
			.run();
		if (!result.changes) return false;
		// On to Readwise Reader and MyMind, as the routing says (SI-562). Once per item.
		if (patch.starred) queueForwards(tx, userId, [itemId], 'star', now);
		return true;
	}, IMMEDIATE);
}

/** A vote of the user's (SI-544), with what the feedback loop (SI-546) learns from. */
export interface ItemVote {
	itemId: string;
	sourceId: string;
	vote: -1 | 1;
	reason: VoteReason | null;
	votedAt: Date;
}

/**
 * The user's votes, most recent first, also on items of unfollowed sources: the feedback loop's
 * input (SI-546). `since` leaves out older votes. Served by user_items_voted_idx.
 */
export function votes(
	db: Db,
	userId: string,
	options: { since?: Date; limit?: number } = {}
): ItemVote[] {
	const { since, limit = 1000 } = options;
	return db
		.select({
			itemId: userItems.itemId,
			sourceId: items.sourceId,
			vote: userItems.vote,
			reason: userItems.voteReason,
			votedAt: userItems.votedAt
		})
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.where(
			and(
				eq(userItems.userId, userId),
				isNotNull(userItems.votedAt),
				since ? gte(userItems.votedAt, since) : undefined
			)
		)
		.orderBy(desc(userItems.votedAt))
		.limit(limit)
		.all()
		.map((row) => ({ ...row, vote: row.vote < 0 ? -1 : 1, votedAt: row.votedAt! }));
}

/** One item of the user's stream with its full content, for the reader view. */
export function getItem(db: Db, userId: string, itemId: string) {
	const row =
		db
			.select({
				...streamColumns,
				content: items.content,
				contentPrunedAt: items.contentPrunedAt,
				contentExtractedAt: items.contentExtractedAt,
				extractionError: items.extractionError,
				/** Where the AI's text came from: the article, a transcript, the feed (SI-535). */
				textSource: items.textSource,
				/** A video whose transcript the extract stage stored (SI-535): the reader offers it. */
				hasTranscript:
					sql<boolean>`(${items.textSource} = 'transcript' and ${items.text} is not null)`.mapWith(
						Boolean
					)
			})
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.innerJoin(sources, eq(sources.id, items.sourceId))
			// A left join: an item stays readable after its source is unsubscribed (starred items).
			.leftJoin(
				subscriptions,
				and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
			)
			.where(and(eq(userItems.userId, userId), eq(userItems.itemId, itemId)))
			.get() ?? null;
	if (!row) return null;
	// The summary with its key points (SI-536), chosen like the stream's summary column.
	const summary = itemSummary(db, userId, itemId);
	return {
		...row,
		claimCheck: claimCheck(db, userId, itemId),
		summary: summary?.summary ?? null,
		keyPoints: summary?.keyPoints ?? [],
		summaryLanguage: summary?.language ?? null,
		originalLanguage: summary?.originalLanguage ?? null
	};
}

/** The reader's claim check of an item or its story (SI-551). docs/research.md */
export function claimCheck(db: Db, userId: string, itemId: string) {
	const research = researchOf(db, userId, itemId);
	if (!research) return null;
	const { itemId: checked, summary, claims, sourceCount, trigger, model, createdAt } = research;
	return { itemId: checked, summary, claims, sourceCount, trigger, model, createdAt };
}

/**
 * The transcript of a video in the user's stream, as the extract stage stored it for the AI
 * stages (SI-535): plain text, the captions' lines joined. Null when the item isn't the user's,
 * isn't a video with a transcript, or its text was pruned after the retention period.
 */
export function itemTranscript(
	db: Db,
	userId: string,
	itemId: string
): { text: string; wordCount: number | null } | null {
	const row = db
		.select({ text: items.text, wordCount: items.wordCount })
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.where(
			and(
				eq(userItems.userId, userId),
				eq(userItems.itemId, itemId),
				eq(items.textSource, 'transcript'),
				isNotNull(items.text)
			)
		)
		.get();
	return row?.text ? { text: row.text, wordCount: row.wordCount } : null;
}

/** Marks several of the user's items as read or unread. Returns how many changed. */
export function markItemsRead(
	db: Db,
	userId: string,
	itemIds: string[],
	read = true,
	now: Date = new Date()
): number {
	const ids = [...new Set(itemIds)];
	if (!ids.length) return 0;
	return db
		.update(userItems)
		.set({ readAt: read ? now : null })
		.where(
			and(
				eq(userItems.userId, userId),
				inArray(userItems.itemId, ids),
				read ? isNull(userItems.readAt) : isNotNull(userItems.readAt)
			)
		)
		.run().changes;
}

export interface MarkAllReadOptions extends StreamFilter {
	/**
	 * Only items that arrived in the stream by then, usually when the page loaded. A feed can
	 * deliver an item today dated last week: it sorts below `upTo`, but the user hasn't seen it.
	 */
	arrivedBy?: Date;
	now?: Date;
}

/**
 * "Mark all as read": every unread item at or below `upTo`, usually the newest item the user
 * has seen, and with `arrivedBy` only those that had arrived by then. Without `upTo`, every
 * unread item (a stream sorted by a score has no "newest item seen"). With a tag or score
 * bounds, only the items the filtered stream shows. Returns how many changed.
 */
export function markAllRead(
	db: Db,
	userId: string,
	upTo: StreamCursor | undefined,
	{ arrivedBy, tagId, keywordId, topicId, scores, now = new Date() }: MarkAllReadOptions = {}
): number {
	return db
		.update(userItems)
		.set({ readAt: now })
		.where(
			and(
				eq(userItems.userId, userId),
				isNull(userItems.readAt),
				upTo ? atOrAfter(upTo) : undefined,
				arrivedBy ? lte(userItems.createdAt, arrivedBy) : undefined,
				taggedItems(db, userId, tagId),
				withKeyword(keywordId),
				withTopic(topicId),
				scoreBounds(scores),
				hiddenItems(db, userId),
				passedGateItems(userId)
			)
		)
		.run().changes;
}

/**
 * Unread items in the user's stream (paused sources left out), with a tag only of its sources,
 * with score bounds only those in them.
 */
export function unreadCount(
	db: Db,
	userId: string,
	{ tagId, keywordId, topicId, scores }: StreamFilter = {}
): number {
	return (
		db
			.select({ n: count() })
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.innerJoin(
				subscriptions,
				and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
			)
			.where(
				and(
					unreadInStream(db, userId),
					taggedSubscription(tagId),
					withKeyword(keywordId),
					withTopic(topicId),
					scoreBounds(scores)
				)
			)
			.get()?.n ?? 0
	);
}

/**
 * The user's items the stream counts as unread: in a source they follow and haven't paused, not
 * filtered out or muted, the lead of their story, not a hidden kind of video. For a query that
 * joins items and subscriptions, such as unreadCount() and the push notifications (SI-583).
 */
export function unreadInStream(db: Db, userId: string) {
	return and(
		eq(userItems.userId, userId),
		isNull(userItems.readAt),
		eq(subscriptions.paused, false),
		passedGate,
		storyLead,
		visibleVideos(db, userId)
	);
}

/**
 * The ids of the user's tags that have something to show in a view of the stream: an unread item
 * (`unreadOnly`) or any item, within the score bounds. Behind the tag filter, so it offers no tag
 * that would show an empty stream.
 */
export function streamTagIds(
	db: Db,
	userId: string,
	options: { unreadOnly?: boolean; scores?: ScoreFilter } = {}
): string[] {
	return streamTagIdsQuery(db, userId, options)
		.all()
		.map((row) => row.tagId);
}

/**
 * The query behind streamTagIds(), for its query-plan test. It goes from the user's subscriptions
 * to their sources' items (items_source_published_idx) and then to the user's row of each item
 * (user_items' key). CROSS JOIN fixes that order: left to choose, SQLite walked all of the
 * user's items once per subscription, 40 seconds for 1,000 subscriptions and 22,000 items.
 */
export function streamTagIdsQuery(
	db: Db,
	userId: string,
	{ unreadOnly = false, scores }: { unreadOnly?: boolean; scores?: ScoreFilter } = {}
) {
	const filters = and(
		unreadOnly ? isNull(userItems.readAt) : undefined,
		passedGate,
		storyLead,
		scoreBounds(scores),
		visibleVideos(db, userId)
	);
	const hasItem = sql`(select 1 from ${items} cross join ${userItems} on ${userItems.userId} = ${userId} and ${userItems.itemId} = ${items.id} where ${items.sourceId} = ${subscriptions.sourceId} and ${filters} limit 1)`;
	return db
		.selectDistinct({ tagId: subscriptionTags.tagId })
		.from(subscriptions)
		.innerJoin(subscriptionTags, eq(subscriptionTags.subscriptionId, subscriptions.id))
		.where(
			and(eq(subscriptions.userId, userId), eq(subscriptions.paused, false), sql`exists ${hasItem}`)
		);
}

/**
 * Items that reached the user's stream after `since` (arrival, not publish date: a feed can
 * deliver an item dated last week today). Behind the "12 new items" pill.
 */
export function arrivedSince(
	db: Db,
	userId: string,
	since: Date,
	{ tagId, keywordId, topicId, scores }: StreamFilter = {}
): number {
	return (
		db
			.select({ n: count() })
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.innerJoin(
				subscriptions,
				and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
			)
			.where(
				and(
					eq(userItems.userId, userId),
					gt(userItems.createdAt, since),
					eq(subscriptions.paused, false),
					passedGate,
					storyLead,
					taggedSubscription(tagId),
					withKeyword(keywordId),
					withTopic(topicId),
					scoreBounds(scores),
					visibleVideos(db, userId)
				)
			)
			.get()?.n ?? 0
	);
}

/**
 * Items the gate filtered out of the user's stream (paused sources and hidden videos left out,
 * as in the stream): the Filtered view's count.
 */
export function filteredCount(db: Db, userId: string): number {
	return (
		db
			.select({ n: count() })
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.innerJoin(
				subscriptions,
				and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
			)
			.where(
				and(
					eq(userItems.userId, userId),
					eq(subscriptions.paused, false),
					filteredByGate,
					visibleVideos(db, userId)
				)
			)
			.get()?.n ?? 0
	);
}

/** Where an item's card image comes from: its own image, or a screenshot of its page (SI-543). */
export type ItemImage = { kind: 'image'; url: string } | { kind: 'screenshot'; pageUrl: string };

/**
 * The image of an item in the user's stream, for the image cache (SI-527): the image's URL, or
 * the page whose screenshot stands in for it. Null when it has neither.
 */
export function itemImage(db: Db, userId: string, itemId: string): ItemImage | null {
	const row = db
		.select({ imageUrl: items.imageUrl, url: items.url, screenshotAt: items.screenshotAt })
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.where(and(eq(userItems.userId, userId), eq(userItems.itemId, itemId)))
		.get();
	if (row?.imageUrl) return { kind: 'image', url: row.imageUrl };
	if (row?.screenshotAt && row.url) return { kind: 'screenshot', pageUrl: row.url };
	return null;
}
