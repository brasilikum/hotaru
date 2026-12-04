// The story timeline (SI-553): how a story developed, item by item, and the stories the user
// follows. Built on the stories of the dedupe stage (SI-540, stories.ts). docs/stories.md
import { and, asc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
	items,
	sources,
	storyFollows,
	subscriptions,
	userItems,
	type StoryMatch
} from '../db/schema.ts';
import { localDate } from '../ai/calendar.ts';
import { userTimeZone } from '../ai/ledger.ts';
import { storyMemberShows } from './stories.ts';
import { summaryColumn } from './summaries.ts';

/** The overview lists the stories that started in this many days, today included. */
export const STORY_OVERVIEW_DAYS = 7;
/** At most this many stories per day in the overview, the most covered first. */
export const MAX_STORIES_PER_DAY = 10;

const DAY = 86_400_000;

/** One of a story's items, as the timeline shows it. */
export interface StoryEntry {
	itemId: string;
	title: string;
	url: string | null;
	sourceId: string;
	sourceTitle: string;
	sourceSiteUrl: string | null;
	publishedAt: Date;
	/** When it joined the story. Null for items grouped before SI-553 that the backfill missed. */
	joinedAt: Date | null;
	/** How it joined: the same URL, or a same-story check. Null for the item that started it. */
	match: StoryMatch | null;
	readAt: Date | null;
	starredAt: Date | null;
	summary: string | null;
	/** The story's first item you can see: the first report. Later ones are its coverage. */
	first: boolean;
	/** Joined after you last looked at a story you follow. */
	isNew: boolean;
}

/** A source of the story, with how many of its items are in it. */
export interface StorySource {
	sourceId: string;
	sourceTitle: string;
	items: number;
	/** When the source first reported the story. */
	firstAt: Date;
}

export interface StoryTimeline {
	storyId: string;
	/** The title of the first item you can see, not the stored one: that may be another user's. */
	title: string;
	/** When the first item you can see was published. */
	startedAt: Date;
	/** When the newest item you can see joined (or was published, for old stories). */
	updatedAt: Date;
	following: boolean;
	followedAt: Date | null;
	/** When you last looked at the story, if you follow it: what "new" compares. */
	seenAt: Date | null;
	/** Items that joined since then. 0 for a story you don't follow. */
	newCount: number;
	/** Oldest first. */
	entries: StoryEntry[];
	/** In the order they first reported it. */
	sources: StorySource[];
}

/** Which members to read: of some stories, or of every story, published since a time. */
export type StoryScope = { storyIds: string[] } | { since: Date };

/**
 * A story's items the user can see, by the same rule as the stream (stories.ts, memberShows),
 * oldest first. Of some stories, the query starts from their items (items_story_idx): the `+`
 * keeps SQLite from walking the user's whole stream (user_items_stream_idx) for a few rows
 * instead. Since a time, it's a range of the user's stream.
 */
export function storyMembersQuery(db: Db, userId: string, scope: StoryScope) {
	const byStory = 'storyIds' in scope;
	return db
		.select({
			storyId: sql<string>`${items.storyId}`,
			itemId: items.id,
			title: items.title,
			url: items.url,
			sourceId: sources.id,
			sourceTitle: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
			sourceSiteUrl: sources.siteUrl,
			publishedAt: userItems.publishedAt,
			joinedAt: items.storyJoinedAt,
			match: items.storyMatch,
			readAt: userItems.readAt,
			starredAt: userItems.starredAt,
			summary: summaryColumn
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
				byStory ? sql`+${userItems.userId} = ${userId}` : eq(userItems.userId, userId),
				byStory
					? inArray(items.storyId, scope.storyIds)
					: and(isNotNull(items.storyId), gte(userItems.publishedAt, scope.since)),
				storyMemberShows
			)
		)
		.orderBy(
			...(byStory
				? [asc(items.publishedAt), asc(items.id)]
				: [asc(userItems.publishedAt), asc(userItems.itemId)])
		);
}

type MemberRow = ReturnType<ReturnType<typeof storyMembersQuery>['all']>[number];

/** When a member last changed the story for the user: joined it, or else was published. */
const changedAt = (row: Pick<MemberRow, 'joinedAt' | 'publishedAt'>) =>
	(row.joinedAt ?? row.publishedAt).getTime();

const isNew = (row: Pick<MemberRow, 'joinedAt'>, seenAt: Date | null) =>
	Boolean(seenAt && row.joinedAt && row.joinedAt > seenAt);

function follows(db: Db, userId: string, storyIds: string[]) {
	if (!storyIds.length) return new Map<string, { followedAt: Date; seenAt: Date }>();
	return new Map(
		db
			.select({
				storyId: storyFollows.storyId,
				followedAt: storyFollows.followedAt,
				seenAt: storyFollows.seenAt
			})
			.from(storyFollows)
			.where(and(eq(storyFollows.userId, userId), inArray(storyFollows.storyId, storyIds)))
			.all()
			.map(({ storyId, ...follow }) => [storyId, follow])
	);
}

/**
 * A story as the user sees it: its items from the sources they follow, oldest first, and those
 * sources. Null when they see none of its items (another user's story, or every item split off):
 * the page then says it's not in their stream. Changes nothing, so a preload may call it.
 */
export function storyTimeline(db: Db, userId: string, storyId: string): StoryTimeline | null {
	const rows = storyMembersQuery(db, userId, { storyIds: [storyId] }).all();
	const first = rows[0];
	if (!first) return null;
	const follow = follows(db, userId, [storyId]).get(storyId);
	const seenAt = follow?.seenAt ?? null;

	const bySource = new Map<string, StorySource>();
	for (const row of rows) {
		const source = bySource.get(row.sourceId);
		if (source) source.items++;
		else
			bySource.set(row.sourceId, {
				sourceId: row.sourceId,
				sourceTitle: row.sourceTitle,
				items: 1,
				firstAt: row.publishedAt
			});
	}
	const entries = rows.map((row, n): StoryEntry => ({
		itemId: row.itemId,
		title: row.title,
		url: row.url,
		sourceId: row.sourceId,
		sourceTitle: row.sourceTitle,
		sourceSiteUrl: row.sourceSiteUrl,
		publishedAt: row.publishedAt,
		joinedAt: row.joinedAt,
		match: row.match,
		readAt: row.readAt,
		starredAt: row.starredAt,
		summary: row.summary,
		first: n === 0,
		isNew: isNew(row, seenAt)
	}));
	return {
		storyId,
		title: first.title,
		startedAt: first.publishedAt,
		updatedAt: new Date(Math.max(...rows.map(changedAt))),
		following: Boolean(follow),
		followedAt: follow?.followedAt ?? null,
		seenAt,
		newCount: entries.filter((entry) => entry.isNew).length,
		entries,
		sources: [...bySource.values()]
	};
}

/** A story in the overview. */
export interface StorySummary {
	storyId: string;
	/** The first item you can see: its title, and the item that stands for it in the stream. */
	title: string;
	leadItemId: string;
	startedAt: Date;
	updatedAt: Date;
	/** Items you can see, and the sources they come from. */
	size: number;
	sourceCount: number;
	unread: number;
	following: boolean;
	newCount: number;
}

export interface StoriesOverview {
	timeZone: string;
	/** Stories you follow: those with updates first, then the most recently changed. */
	followed: StorySummary[];
	/** Stories of two sources or more that started in the last days, newest day first. */
	days: { date: string; stories: StorySummary[] }[];
}

function summarize(
	storyId: string,
	rows: MemberRow[],
	follow: { seenAt: Date } | undefined
): StorySummary {
	const lead = rows[0]!;
	return {
		storyId,
		title: lead.title,
		leadItemId: lead.itemId,
		startedAt: lead.publishedAt,
		updatedAt: new Date(Math.max(...rows.map(changedAt))),
		size: rows.length,
		sourceCount: new Set(rows.map((row) => row.sourceId)).size,
		unread: rows.filter((row) => !row.readAt).length,
		following: Boolean(follow),
		newCount: follow ? rows.filter((row) => isNew(row, follow.seenAt)).length : 0
	};
}

function byStory(rows: MemberRow[]) {
	const groups = new Map<string, MemberRow[]>();
	for (const row of rows) {
		const group = groups.get(row.storyId);
		if (group) group.push(row);
		else groups.set(row.storyId, [row]);
	}
	return groups;
}

/**
 * The stories page: the stories the user follows, and the week's stories by the day they started,
 * the most covered first. A story counts on the day of its first item the user can see.
 */
export function storiesOverview(db: Db, userId: string, now: Date = new Date()): StoriesOverview {
	const timeZone = userTimeZone(db, userId);

	const followedIds = db
		.select({ storyId: storyFollows.storyId })
		.from(storyFollows)
		.where(eq(storyFollows.userId, userId))
		.all()
		.map((row) => row.storyId);
	const followMap = follows(db, userId, followedIds);
	const followed = followedIds.length
		? [...byStory(storyMembersQuery(db, userId, { storyIds: followedIds }).all())]
				.map(([storyId, rows]) => summarize(storyId, rows, followMap.get(storyId)))
				.sort(
					(a, b) =>
						Number(b.newCount > 0) - Number(a.newCount > 0) ||
						b.updatedAt.getTime() - a.updatedAt.getTime()
				)
		: [];

	// A story's first item may be a few days older than the week's: the dedupe window.
	const since = new Date(now.getTime() - STORY_OVERVIEW_DAYS * DAY);
	const lookback = new Date(since.getTime() - 3 * DAY);
	const recent = byStory(storyMembersQuery(db, userId, { since: lookback }).all());
	const days = new Map<string, StorySummary[]>();
	for (const [storyId, rows] of recent) {
		const story = summarize(storyId, rows, followMap.get(storyId));
		if (story.sourceCount < 2 || story.startedAt < since) continue;
		const date = localDate(story.startedAt, timeZone);
		const day = days.get(date);
		if (day) day.push(story);
		else days.set(date, [story]);
	}
	return {
		timeZone,
		followed,
		days: [...days]
			.sort(([a], [b]) => b.localeCompare(a))
			.map(([date, stories]) => ({
				date,
				stories: stories
					.sort(
						(a, b) =>
							b.sourceCount - a.sourceCount ||
							b.size - a.size ||
							b.updatedAt.getTime() - a.updatedAt.getTime()
					)
					.slice(0, MAX_STORIES_PER_DAY)
			}))
	};
}

/**
 * Follows a story, or stops following it. Following starts with nothing new: what's there now
 * counts as seen. Following again keeps when you first did. False when the user sees none of the
 * story's items.
 */
export function followStory(
	db: Db,
	userId: string,
	storyId: string,
	follow: boolean,
	now: Date = new Date()
): boolean {
	if (
		!storyMembersQuery(db, userId, { storyIds: [storyId] })
			.limit(1)
			.get()
	)
		return false;
	if (follow)
		db.insert(storyFollows)
			.values({ userId, storyId, followedAt: now, seenAt: now })
			.onConflictDoNothing()
			.run();
	else
		db.delete(storyFollows)
			.where(and(eq(storyFollows.userId, userId), eq(storyFollows.storyId, storyId)))
			.run();
	return true;
}

/**
 * The user looked at the story: its updates so far are no longer new. Nothing happens for a story
 * they don't follow. Returns whether they follow it.
 */
export function markStorySeen(
	db: Db,
	userId: string,
	storyId: string,
	now: Date = new Date()
): boolean {
	return (
		db
			.update(storyFollows)
			.set({ seenAt: now })
			.where(and(eq(storyFollows.userId, userId), eq(storyFollows.storyId, storyId)))
			.run().changes > 0
	);
}
