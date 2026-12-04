// Stories (SI-540): the same news from several sources, shown as one card. The dedupe stage
// (pipeline/stages/dedupe.ts) puts items into stories; the stream shows each story once, as its
// earliest item the user can see, with the other sources under "also covered by".
// docs/dedupe.md
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import {
	items,
	stories,
	storyFollows,
	subscriptions,
	userItems,
	type StoryMatch
} from '../db/schema.ts';

/** How far apart, in days, two items of one story may be published, for the candidates. */
export const STORY_WINDOW_DAYS = 3;
/** At most this many candidate stories are checked with jev per item. */
export const MAX_STORY_CANDIDATES = 3;
/** Characters of each item's text jev compares, as in the SI-513 spike. */
export const STORY_TEXT_CHARS = 1200;
/** Items of a story jev reads as the story's "developments". */
export const MAX_STORY_DEVELOPMENTS = 3;
/** Other sources listed under "also covered by" on a card. */
export const MAX_ALSO_COVERED = 20;

const DAY = 86_400_000;

/**
 * Whether a story's item shows in the story for its reader, with `su` the reader's user_items row
 * and `ss` their subscription: not split from the story, the source not paused, not muted, not
 * filtered out by the gate (unless the source is marked Always show). The one rule for "also
 * covered by", story sizes, the stream's story cards and the timeline (SI-553), so their counts
 * agree. `storyMemberShows` is the same rule on the drizzle tables.
 */
const memberShows = sql`su.story_split = 0 and ss.paused = 0 and su.muted_by is null
		and (su.gate is not 'filtered' or ss.always_show = 1)`;

/** memberShows on `user_items` and `subscriptions` as drizzle names them. */
export const storyMemberShows = sql`(${userItems.storySplit} = 0 and ${subscriptions.paused} = 0 and ${userItems.mutedBy} is null
		and (${userItems.gate} is not 'filtered' or ${subscriptions.alwaysShow} = 1))`;

/**
 * The other items of the outer row's story the user can see: in their stream, from a source they
 * follow and haven't paused, not filtered out by the gate or muted, not split from the story. For a query
 * that has `items` and `user_items` as the outer row (stream, counts, reader). One range in
 * items_story_idx per row; items without a story skip it. CROSS JOIN keeps SQLite from walking
 * the user's items instead.
 */
const visibleMembers = sql`
	from items si
	cross join user_items su on su.item_id = si.id and su.user_id = ${userItems.userId}
	inner join subscriptions ss on ss.source_id = si.source_id and ss.user_id = su.user_id
	where si.story_id = ${items.storyId} and si.id <> ${items.id} and ${memberShows}`;

/** The outer row is in no story the user sees as one: no story, or split from it. */
const alone = sql`(${items.storyId} is null or ${userItems.storySplit} = 1)`;

/**
 * Leaves out items another item of their story stands for: the story shows once, as its earliest
 * item the user can see (newest first among the stream's own order is unchanged). New coverage of
 * a story doesn't move it. For the stream and every count of it, so "12 unread" matches the cards.
 */
export const storyLead = sql`(${alone} or not exists (select 1 ${visibleMembers}
	and (su.published_at < ${userItems.publishedAt}
		or (su.published_at = ${userItems.publishedAt} and su.item_id < ${userItems.itemId}))))`;

/** How many of the story's items the user can see, the row's own included: 1 without a story. */
export const storySize = sql<number>`(case when ${alone} then 1 else 1 + (select count(*) ${visibleMembers}) end)`;

/** The outer row's story, or null when the user sees it alone (no story, or split from it). */
export const storyIdColumn = sql<
	string | null
>`(case when ${alone} then null else ${items.storyId} end)`;

/** The user follows the outer row's story (SI-553). One primary-key lookup; false when alone. */
export const storyFollowed = sql<boolean>`(case when ${alone} then 0 else exists (
	select 1 from ${storyFollows} sf where sf.user_id = ${userItems.userId} and sf.story_id = ${items.storyId}
) end)`.mapWith(Boolean);

/**
 * Updates of a followed story (SI-553): its items the user can see, the row's own included, that
 * joined it after the user last looked at the story. 0 for a story they don't follow: the
 * primary-key lookup in story_follows finds nothing, and the count isn't run.
 */
export const storyNew = sql<number>`(case when ${alone} then 0 else coalesce((
	select (case when ${items.storyJoinedAt} > sf.seen_at then 1 else 0 end)
		+ (select count(*) ${visibleMembers} and si.story_joined_at > sf.seen_at)
	from ${storyFollows} sf where sf.user_id = ${userItems.userId} and sf.story_id = ${items.storyId}
), 0) end)`.mapWith(Number);

/** Another source's item of the same story, for "also covered by". */
export interface StoryMember {
	itemId: string;
	title: string;
	url: string | null;
	sourceTitle: string;
	publishedAt: Date;
}

/** The story's other items the user can see, oldest first. Empty without a story. */
export const alsoCoveredBy = sql<string>`(case when ${alone} then '[]' else (
	select json_group_array(json(m)) from (
		select json_object('itemId', si.id, 'title', si.title, 'url', si.url,
			'sourceTitle', coalesce(ss.title, so.title, so.url), 'publishedAt', si.published_at) as m
		${sql`from items si
	cross join user_items su on su.item_id = si.id and su.user_id = ${userItems.userId}
	inner join subscriptions ss on ss.source_id = si.source_id and ss.user_id = su.user_id
	inner join sources so on so.id = si.source_id
	where si.story_id = ${items.storyId} and si.id <> ${items.id} and ${memberShows}`}
		order by si.published_at
		limit ${MAX_ALSO_COVERED}
	)) end)`.mapWith((value: string | null): StoryMember[] =>
	(
		(value ? JSON.parse(value) : []) as (Omit<StoryMember, 'publishedAt'> & {
			publishedAt: number;
		})[]
	).map((member) => ({ ...member, publishedAt: new Date(member.publishedAt) }))
);

/** What the dedupe stage reads of an item. */
export interface StoryItem {
	id: string;
	sourceId: string;
	url: string | null;
	title: string;
	/** The extracted text, or the feed's excerpt as text. */
	text: string;
	publishedAt: Date;
	storyId: string | null;
}

const storyItemColumns = {
	id: items.id,
	sourceId: items.sourceId,
	url: items.url,
	title: items.title,
	text: sql<string>`coalesce(${items.text}, html_text(${items.excerpt}), '')`,
	publishedAt: items.publishedAt,
	storyId: items.storyId
};

export function storyItem(db: Db, itemId: string): StoryItem | null {
	return db.select(storyItemColumns).from(items).where(eq(items.id, itemId)).get() ?? null;
}

/**
 * Of `userIds`, the users who have the item in their stream and whose gate let it through (or
 * whose source is marked "always show"). Grouping an item nobody sees isn't worth a call.
 */
export function storyReaders(db: Db, itemId: string, userIds: string[]): string[] {
	if (!userIds.length) return [];
	return db
		.select({ userId: userItems.userId })
		.from(userItems)
		.where(
			and(
				eq(userItems.itemId, itemId),
				inArray(userItems.userId, userIds),
				sql`(${userItems.gate} is not 'filtered' or exists (select 1 from items i inner join subscriptions s on s.source_id = i.source_id and s.user_id = ${userItems.userId} where i.id = ${userItems.itemId} and s.always_show = 1))`
			)
		)
		.all()
		.map((row) => row.userId);
}

/** Words that say nothing about which story a title is, in English and German. */
const STOP_WORDS = new Set(
	(
		'the a an and or of to in on for with is are was were be been by at from as it its this that ' +
		'how why what when who new you your i my we our not but can will has have had more most about ' +
		'into over after than just now all any out up get gets via vs der die das und ist ein eine einen ' +
		'mit von zu im den des für auf nicht sich über bei aus wie was wer neue neuer neues nach vor ' +
		'auch noch nur wird werden hat'
	).split(' ')
);

/** A word as FTS5's tokenizer sees it: lower case, without diacritics. */
const fold = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The words of a title that say which story it is: no stop words, at least three characters. */
export function titleWords(title: string): Map<string, string> {
	const words = new Map<string, string>();
	for (const raw of title.split(/[^\p{L}\p{N}]+/u)) {
		if (raw.length < 3) continue;
		const word = fold(raw);
		if (!STOP_WORDS.has(word) && !words.has(word)) words.set(word, raw);
	}
	return words;
}

/** A name, as in "Nvidia" or "Huang": capitalized, or all capitals and digits like "GPT5". */
const isName = (raw: string) => /^\p{Lu}/u.test(raw);

/**
 * How alike two titles are, 0–1: the shared words over the shorter title's words. 0 unless they
 * share two words, or one long name ("Nvidia"), as in the spike's story-pairs.mjs.
 */
export function titleSimilarity(a: string, b: string): number {
	const wordsA = titleWords(a);
	const wordsB = titleWords(b);
	const shared = [...wordsA.keys()].filter((word) => wordsB.has(word));
	if (!shared.length) return 0;
	if (shared.length === 1) {
		const word = shared[0] as string;
		if (word.length < 6 || !isName(wordsA.get(word)!) || !isName(wordsB.get(word)!)) return 0;
	}
	return shared.length / Math.min(wordsA.size, wordsB.size);
}

/** Items in one of the readers' streams. */
const inReaderStream = (readers: string[]) =>
	sql`exists (select 1 from ${userItems} where ${userItems.itemId} = ${items.id} and ${inArray(userItems.userId, readers)})`;

/** A story an item might belong to: an item already in it, or an item that would start it. */
export interface StoryCandidate {
	/** The item compared with: the closest by title. */
	item: StoryItem;
	/** The story's key: its ID, or the candidate item's ID when it has none yet. */
	key: string;
	/** A URL match needs no check. */
	match: 'url' | 'title';
	similarity: number;
}

/**
 * The stories `item` might belong to, best first, at most MAX_STORY_CANDIDATES: items of other
 * sources in the readers' streams, published within STORY_WINDOW_DAYS. An item with the same
 * canonical URL comes first, alone: that's the same article. Otherwise the title's words are
 * looked up in the full-text index (items_fts), and the hits that share enough words are kept.
 * Embeddings would find more (docs/dedupe.md); words find the stories that matter most: the
 * same names.
 */
export function storyCandidates(db: Db, item: StoryItem, readers: string[]): StoryCandidate[] {
	if (!readers.length) return [];
	const otherSource = and(ne(items.id, item.id), ne(items.sourceId, item.sourceId));

	if (item.url) {
		const same = db
			.select(storyItemColumns)
			.from(items)
			.where(and(eq(items.url, item.url), otherSource, inReaderStream(readers)))
			// One that's in a story already, else the oldest.
			.orderBy(sql`${items.storyId} is null`, items.publishedAt)
			.get();
		if (same) return [{ item: same, key: same.storyId ?? same.id, match: 'url', similarity: 1 }];
	}

	const words = titleWords(item.title);
	if (!words.size) return [];
	const match = `title : (${[...words.keys()].map((word) => `"${word}"`).join(' OR ')})`;
	const from = new Date(item.publishedAt.getTime() - STORY_WINDOW_DAYS * DAY);
	const to = new Date(item.publishedAt.getTime() + STORY_WINDOW_DAYS * DAY);
	const hits = db
		.select(storyItemColumns)
		.from(items)
		.where(
			and(
				sql`${items.searchRowid} in (select rowid from items_fts where items_fts match ${match} order by rank limit 200)`,
				otherSource,
				sql`${items.publishedAt} between ${from.getTime()} and ${to.getTime()}`,
				inReaderStream(readers)
			)
		)
		.limit(200)
		.all();

	const best = new Map<string, StoryCandidate>();
	for (const hit of hits) {
		const similarity = titleSimilarity(item.title, hit.title);
		if (!similarity) continue;
		const key = hit.storyId ?? hit.id;
		const current = best.get(key);
		if (!current || similarity > current.similarity)
			best.set(key, { item: hit, key, match: 'title', similarity });
	}
	return [...best.values()]
		.sort(
			(a, b) =>
				b.similarity - a.similarity ||
				Math.abs(a.item.publishedAt.getTime() - item.publishedAt.getTime()) -
					Math.abs(b.item.publishedAt.getTime() - item.publishedAt.getTime())
		)
		.slice(0, MAX_STORY_CANDIDATES);
}

/**
 * What jev compares the item with: the story's first items in the readers' streams, or the
 * candidate alone. Only the readers' items: another user's sources never reach their check.
 */
export function storyDevelopments(
	db: Db,
	candidate: StoryCandidate,
	readers: string[]
): StoryItem[] {
	if (!candidate.item.storyId) return [candidate.item];
	const members = db
		.select(storyItemColumns)
		.from(items)
		.where(and(eq(items.storyId, candidate.item.storyId), inReaderStream(readers)))
		.orderBy(items.publishedAt, items.id)
		.limit(MAX_STORY_DEVELOPMENTS)
		.all();
	return members.length ? members : [candidate.item];
}

/**
 * Puts the item into the candidate's story, starting the story when the candidate has none.
 * Returns the story's ID. Idempotent: an item already in a story stays there, so a stage that
 * runs again after a crash changes nothing.
 */
export function joinStory(
	db: Db,
	itemId: string,
	candidate: StoryItem,
	match: StoryMatch,
	same: number | null,
	now: Date
): string {
	return db.transaction((tx) => {
		const current = tx
			.select({ storyId: items.storyId })
			.from(items)
			.where(eq(items.id, itemId))
			.get();
		if (current?.storyId) return current.storyId;
		let storyId =
			tx.select({ storyId: items.storyId }).from(items).where(eq(items.id, candidate.id)).get()
				?.storyId ?? null;
		if (!storyId) {
			storyId = tx
				.insert(stories)
				.values({ title: candidate.title, createdAt: now, updatedAt: now })
				.returning({ id: stories.id })
				.get().id;
			tx.update(items).set({ storyId, storyJoinedAt: now }).where(eq(items.id, candidate.id)).run();
		}
		tx.update(items)
			.set({ storyId, storyMatch: match, storySame: same, storyJoinedAt: now })
			.where(eq(items.id, itemId))
			.run();
		tx.update(stories).set({ updatedAt: now }).where(eq(stories.id, storyId)).run();
		return storyId;
	}, IMMEDIATE);
}
