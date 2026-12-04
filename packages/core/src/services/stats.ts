// The stats dashboard (SI-555): numbers about a user's information diet, for the last 30 days.
// Read-only: everything comes from rows other features write. docs/stats.md
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
	aiCalls,
	itemKeywords,
	itemPipeline,
	items,
	keywords,
	topics,
	userItems,
	type SourceStatus
} from '../db/schema.ts';
import { costOverview } from '../ai/ledger.ts';
import { startOfDay } from '../ai/calendar.ts';
import { LABEL_THRESHOLD } from './labels.ts';
import { listSubscriptions, type SubscriptionView } from './sources.ts';

/** The days the dashboard looks back. */
export const STATS_DAYS = 30;
/** Trending keywords compare the last this many days with the ones before them. */
export const TREND_DAYS = 7;
/** Items a source needs in the period before its read and Hype shares say anything. */
export const MIN_SOURCE_ITEMS = 5;
/** Items a keyword needs in either half of the trend before it counts as rising or falling. */
export const MIN_TREND_ITEMS = 3;
/** How many keywords the top, rising and falling lists show. */
const KEYWORD_LIST = 10;

// Times are counted in quarter hours in SQL, then put into the user's local days and hours here:
// SQLite only knows UTC, and a quarter hour fits every time zone's offset.
const QUARTER_MS = 15 * 60 * 1000;

/** A followed source that stopped working or posting, for the clean-up lists. */
export interface StatsSource {
	subscriptionId: string;
	title: string;
	/** The feed (or page) Hotaru fetches. */
	url: string;
	/** The human-facing site, if the source ever named one. */
	siteUrl: string | null;
	status: SourceStatus;
	paused: boolean;
	lastItemAt: Date | null;
	lastFetchedAt: Date | null;
	consecutiveFailures: number;
	lastError: string | null;
}

/** What a followed source brought in the period, and what the user and the AI made of it. */
export interface SourceActivity {
	subscriptionId: string;
	title: string;
	status: SourceStatus;
	paused: boolean;
	/** Items that arrived in the period. */
	items: number;
	perDay: number;
	/** Items marked read, however: opened, scrolled past, Mark all as read or a rule. */
	read: number;
	/** Items the user opened: in the reader, on their page or as the original. Real reads. */
	opened: number;
	/** `opened` of `items`, 0–1. Null under MIN_SOURCE_ITEMS items. */
	openedShare: number | null;
	starred: number;
	/** Items with scores. */
	scored: number;
	/** Scored items with Hype at least LABEL_THRESHOLD, 0–1. Null under MIN_SOURCE_ITEMS. */
	hypeShare: number | null;
	/** The same for Signal. */
	signalShare: number | null;
}

export interface KeywordCount {
	id: string;
	name: string;
	/** Items in the period. */
	items: number;
	/** Items published in the last TREND_DAYS days, and in the TREND_DAYS before. */
	recent: number;
	previous: number;
}

export interface StatsOverview {
	days: number;
	timeZone: string;
	/** The first day's start: the period runs from here to now. */
	since: Date;
	/** The local dates of the period, oldest first (YYYY-MM-DD). Every series below has one value per date. */
	dates: string[];
	sources: {
		/** Every followed source, paused ones included. */
		total: number;
		paused: number;
		/** Sources that aren't paused, by status. */
		byStatus: Record<SourceStatus, number>;
		dead: StatsSource[];
		hibernating: StatsSource[];
		failing: StatsSource[];
		/** Sources with items in the period, most items first. */
		activity: SourceActivity[];
	};
	reading: {
		/** Items that arrived per day. */
		arrived: number[];
		/** Items opened per day: in the reader, on their page or as the original. Real reads. */
		opened: number[];
		/**
		 * Items marked read per day without being opened: scrolled past, Mark all as read, `m` or
		 * a rule.
		 */
		markedRead: number[];
		starred: number[];
		/** Items opened per hour of the day, 0–23 in the user's time zone. */
		byHour: number[];
		totals: { arrived: number; opened: number; markedRead: number; starred: number };
	};
	topics: {
		/** The keywords with the most items in the period. */
		top: KeywordCount[];
		/** Most gained, comparing the last TREND_DAYS days with the ones before. */
		rising: KeywordCount[];
		falling: KeywordCount[];
		/** The broader topics (SI-552) by items in the period. */
		topics: { name: string; items: number }[];
	};
	system: {
		fetch: {
			/** Sources that aren't paused. */
			active: number;
			/** Of those, how many fetched fine on their last try (ok or hibernating). */
			healthy: number;
			/** healthy / active, 0–1; null without active sources. A snapshot, not a history. */
			rate: number | null;
		};
		pipeline: {
			/** Items through the AI pipeline per day, by how they ended. */
			done: number[];
			skipped: number[];
			failed: number[];
			/** Waiting or running now. */
			waiting: number;
		};
		costs: {
			/** AI spend per day, in US dollars. */
			perDay: number[];
			budgetUsd: number;
			spentUsd: number;
			forecastUsd: number;
			reached: boolean;
			monthStart: Date;
			resetsAt: Date;
		};
	};
}

/** The starts of the last `days` local days, oldest first, and the end of today as the last entry. */
function dayStarts(now: Date, timeZone: string, days: number): number[] {
	const starts = [startOfDay(now, timeZone).getTime()];
	while (starts.length < days)
		starts.unshift(startOfDay(new Date(starts[0]! - 1), timeZone).getTime());
	return [...starts, Number.POSITIVE_INFINITY];
}

/** The day a time falls on: the index into `starts`, or -1 before the first. */
function dayOf(starts: number[], at: number): number {
	let low = 0;
	let high = starts.length - 2;
	if (at < starts[0]!) return -1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if (starts[mid]! <= at) low = mid;
		else high = mid - 1;
	}
	return low;
}

/** Quarter-hour counts into one value per day. */
function perDay(rows: { quarter: number; n: number }[], starts: number[]): number[] {
	const out = Array.from({ length: starts.length - 1 }, () => 0);
	for (const row of rows) {
		const day = dayOf(starts, row.quarter * QUARTER_MS);
		if (day >= 0) out[day]! += row.n;
	}
	return out;
}

const quarter = (column: unknown) => sql<number>`cast(${column} / ${QUARTER_MS} as integer)`;

function localDateOf(at: number, format: Intl.DateTimeFormat): string {
	const parts = format.formatToParts(new Date(at));
	const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
	return `${part('year')}-${part('month')}-${part('day')}`;
}

function statsSource(s: SubscriptionView): StatsSource {
	return {
		subscriptionId: s.id,
		title: s.title,
		url: s.url,
		siteUrl: s.siteUrl,
		status: s.status,
		paused: s.paused,
		lastItemAt: s.lastItemAt,
		lastFetchedAt: s.lastFetchedAt,
		consecutiveFailures: s.consecutiveFailures,
		lastError: s.lastError
	};
}

const share = (part: number, whole: number) => (whole >= MIN_SOURCE_ITEMS ? part / whole : null);

export function statsOverview(db: Db, userId: string, now: Date = new Date()): StatsOverview {
	const costs = costOverview(db, userId, now);
	const timeZone = costs.timeZone;
	const starts = dayStarts(now, timeZone, STATS_DAYS);
	const since = new Date(starts[0]!);
	const dateFormat = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	});
	const dates = starts.slice(0, -1).map((start) => localDateOf(start, dateFormat));
	const mine = eq(userItems.userId, userId);

	// Sources.
	const subscriptions = listSubscriptions(db, userId);
	const active = subscriptions.filter((s) => !s.paused);
	const byStatus: Record<SourceStatus, number> = { ok: 0, failing: 0, dead: 0, hibernating: 0 };
	for (const s of active) byStatus[s.status]++;
	const withStatus = (status: SourceStatus) =>
		subscriptions.filter((s) => s.status === status).map(statsSource);

	const sourceRows = db
		.select({
			sourceId: items.sourceId,
			items: sql<number>`count(*)`,
			read: sql<number>`coalesce(sum(${userItems.readAt} is not null), 0)`,
			opened: sql<number>`coalesce(sum(${userItems.openedAt} is not null), 0)`,
			starred: sql<number>`coalesce(sum(${userItems.starredAt} is not null), 0)`,
			scored: sql<number>`coalesce(sum(${userItems.hype} is not null), 0)`,
			hype: sql<number>`coalesce(sum(${userItems.hype} >= ${LABEL_THRESHOLD}), 0)`,
			signal: sql<number>`coalesce(sum(${userItems.signal} >= ${LABEL_THRESHOLD}), 0)`
		})
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.where(and(mine, gte(userItems.createdAt, since)))
		.groupBy(items.sourceId)
		.all();
	const bySource = new Map(sourceRows.map((row) => [row.sourceId, row]));
	const elapsedDays = Math.max(1, (now.getTime() - since.getTime()) / 86_400_000);
	const activity: SourceActivity[] = subscriptions
		.flatMap((s) => {
			const row = bySource.get(s.sourceId);
			if (!row) return [];
			return [
				{
					subscriptionId: s.id,
					title: s.title,
					status: s.status,
					paused: s.paused,
					items: row.items,
					perDay: row.items / elapsedDays,
					read: row.read,
					opened: row.opened,
					openedShare: share(row.opened, row.items),
					starred: row.starred,
					scored: row.scored,
					hypeShare: share(row.hype, row.scored),
					signalShare: share(row.signal, row.scored)
				}
			];
		})
		.sort((a, b) => b.items - a.items || a.title.localeCompare(b.title));

	// Reading.
	const arrivedRows = db
		.select({ quarter: quarter(userItems.createdAt), n: sql<number>`count(*)` })
		.from(userItems)
		.where(and(mine, gte(userItems.createdAt, since)))
		.groupBy(sql`1`)
		.all();
	const openedRows = db
		.select({ quarter: quarter(userItems.openedAt), n: sql<number>`count(*)` })
		.from(userItems)
		.where(and(mine, gte(userItems.openedAt, since)))
		.groupBy(sql`1`)
		.all();
	// Read without being opened. An item scrolled past and opened later counts as opened only.
	const markedRows = db
		.select({ quarter: quarter(userItems.readAt), n: sql<number>`count(*)` })
		.from(userItems)
		.where(and(mine, gte(userItems.readAt, since), isNull(userItems.openedAt)))
		.groupBy(sql`1`)
		.all();
	const starredRows = db
		.select({ quarter: quarter(userItems.starredAt), n: sql<number>`count(*)` })
		.from(userItems)
		.where(and(mine, gte(userItems.starredAt, since)))
		.groupBy(sql`1`)
		.all();
	const hourFormat = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hour: 'numeric',
		hourCycle: 'h23'
	});
	const byHour = Array.from({ length: 24 }, () => 0);
	for (const row of openedRows) {
		const hour = Number(hourFormat.format(new Date(row.quarter * QUARTER_MS))) % 24;
		byHour[hour]! += row.n;
	}

	const arrived = perDay(arrivedRows, starts);
	const opened = perDay(openedRows, starts);
	const markedRead = perDay(markedRows, starts);
	const starred = perDay(starredRows, starts);
	const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

	// Topics: by the items' publish dates, so a new source's backfill lands on the days its
	// items came out instead of looking like a trend today.
	const recentStart = now.getTime() - TREND_DAYS * 86_400_000;
	const previousStart = recentStart - TREND_DAYS * 86_400_000;
	const keywordRows = db
		.select({
			id: keywords.id,
			name: keywords.name,
			items: sql<number>`count(*)`,
			recent: sql<number>`coalesce(sum(${userItems.publishedAt} >= ${recentStart}), 0)`,
			previous: sql<number>`coalesce(sum(${userItems.publishedAt} >= ${previousStart} and ${userItems.publishedAt} < ${recentStart}), 0)`
		})
		.from(userItems)
		.innerJoin(
			itemKeywords,
			and(eq(itemKeywords.userId, userItems.userId), eq(itemKeywords.itemId, userItems.itemId))
		)
		.innerJoin(keywords, eq(keywords.id, itemKeywords.keywordId))
		.where(
			and(
				mine,
				gte(userItems.publishedAt, since),
				sql`${userItems.publishedAt} <= ${now.getTime()}`
			)
		)
		.groupBy(keywords.id)
		.all();
	const byName = (a: KeywordCount, b: KeywordCount) => a.name.localeCompare(b.name);
	const top = [...keywordRows]
		.sort((a, b) => b.items - a.items || byName(a, b))
		.slice(0, KEYWORD_LIST);
	const rising = keywordRows
		.filter((k) => k.recent > k.previous && k.recent >= MIN_TREND_ITEMS)
		.sort((a, b) => b.recent - b.previous - (a.recent - a.previous) || byName(a, b))
		.slice(0, KEYWORD_LIST);
	const falling = keywordRows
		.filter((k) => k.previous > k.recent && k.previous >= MIN_TREND_ITEMS)
		.sort((a, b) => b.previous - b.recent - (a.previous - a.recent) || byName(a, b))
		.slice(0, KEYWORD_LIST);
	const topicRows = db
		.select({ name: topics.name, items: sql<number>`count(distinct ${userItems.itemId})` })
		.from(userItems)
		.innerJoin(
			itemKeywords,
			and(eq(itemKeywords.userId, userItems.userId), eq(itemKeywords.itemId, userItems.itemId))
		)
		.innerJoin(keywords, eq(keywords.id, itemKeywords.keywordId))
		.innerJoin(topics, eq(topics.id, keywords.topicId))
		.where(
			and(
				mine,
				gte(userItems.publishedAt, since),
				sql`${userItems.publishedAt} <= ${now.getTime()}`
			)
		)
		.groupBy(topics.id)
		.all()
		.sort((a, b) => b.items - a.items || a.name.localeCompare(b.name));

	// System.
	const healthy = byStatus.ok + byStatus.hibernating;
	const pipelineRows = db
		.select({
			quarter: quarter(itemPipeline.finishedAt),
			status: itemPipeline.status,
			n: sql<number>`count(*)`
		})
		.from(itemPipeline)
		.where(
			and(
				eq(itemPipeline.userId, userId),
				gte(itemPipeline.updatedAt, since),
				gte(itemPipeline.finishedAt, since)
			)
		)
		.groupBy(sql`1`, itemPipeline.status)
		.all();
	const pipelineOf = (status: string) =>
		perDay(
			pipelineRows.filter((row) => row.status === status),
			starts
		);
	const waiting =
		db
			.select({ n: sql<number>`count(*)` })
			.from(itemPipeline)
			.where(
				and(eq(itemPipeline.userId, userId), inArray(itemPipeline.status, ['queued', 'running']))
			)
			.get()?.n ?? 0;
	const costRows = db
		.select({ quarter: quarter(aiCalls.createdAt), n: sql<number>`sum(${aiCalls.costUsd})` })
		.from(aiCalls)
		.where(and(eq(aiCalls.userId, userId), gte(aiCalls.createdAt, since)))
		.groupBy(sql`1`)
		.all();

	return {
		days: STATS_DAYS,
		timeZone,
		since,
		dates,
		sources: {
			total: subscriptions.length,
			paused: subscriptions.length - active.length,
			byStatus,
			dead: withStatus('dead'),
			hibernating: withStatus('hibernating'),
			failing: withStatus('failing'),
			activity
		},
		reading: {
			arrived,
			opened,
			markedRead,
			starred,
			byHour,
			totals: {
				arrived: sum(arrived),
				opened: sum(opened),
				markedRead: sum(markedRead),
				starred: sum(starred)
			}
		},
		topics: { top, rising, falling, topics: topicRows },
		system: {
			fetch: {
				active: active.length,
				healthy,
				rate: active.length ? healthy / active.length : null
			},
			pipeline: {
				done: pipelineOf('done'),
				skipped: pipelineOf('skipped'),
				failed: pipelineOf('failed'),
				waiting
			},
			costs: {
				perDay: perDay(costRows, starts),
				budgetUsd: costs.budgetUsd,
				spentUsd: costs.spentUsd,
				forecastUsd: costs.forecastUsd,
				reached: costs.reached,
				monthStart: costs.monthStart,
				resetsAt: costs.resetsAt
			}
		}
	};
}
