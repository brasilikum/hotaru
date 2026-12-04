import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { recordAiCall } from '../ai/ledger.ts';
import type { Db } from '../db/client.ts';
import {
	itemPipeline,
	items,
	keywords,
	sources,
	subscriptions,
	topics,
	userItems,
	userSettings
} from '../db/schema.ts';
import { addItems, markItemsRead, updateItemState } from './items.ts';
import { assignKeywords } from './keywords.ts';
import { subscribe, unsubscribeDead } from './sources.ts';
import { MIN_SOURCE_ITEMS, STATS_DAYS, statsOverview } from './stats.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let bob: string;
// Sunday, November 15, 2026, 13:00 in Berlin (UTC+1).
const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	db.insert(userSettings).values({ userId: alice, timeZone: 'Europe/Berlin' }).run();
});

/** A feed `userId` follows, with `count` items published (and arrived) `ago` before NOW. */
function feed(name: string, count: number, userId = alice, ago = (i: number) => i * HOUR) {
	const { source, subscription } = subscribe(db, userId, {
		type: 'rss',
		url: `https://${name}.test/feed`,
		title: name
	});
	addItems(
		db,
		source.id,
		Array.from({ length: count }, (_, i) => ({
			guid: `${name}-${i}`,
			title: `${name} ${i}`,
			publishedAt: new Date(NOW.getTime() - ago(i))
		}))
	);
	const ids = Array.from(
		{ length: count },
		(_, i) =>
			db
				.select({ id: items.id })
				.from(items)
				.where(eq(items.guid, `${name}-${i}`))
				.get()!.id
	);
	// Arrived when published, not when the test ran.
	for (const [i, id] of ids.entries())
		db.update(userItems)
			.set({ createdAt: new Date(NOW.getTime() - ago(i)) })
			.where(and(eq(userItems.itemId, id), eq(userItems.userId, userId)))
			.run();
	return { sourceId: source.id, subscriptionId: subscription.id, ids };
}

const setStatus = (sourceId: string, status: 'ok' | 'failing' | 'dead' | 'hibernating') =>
	db.update(sources).set({ status }).where(eq(sources.id, sourceId)).run();

const scores = (itemId: string, hype: number, signal: number) =>
	db
		.update(userItems)
		.set({ hype, signal, facts: 0.5 })
		.where(and(eq(userItems.userId, alice), eq(userItems.itemId, itemId)))
		.run();

describe('statsOverview', () => {
	it('is all zeros for a user with nothing', () => {
		const stats = statsOverview(db, alice, NOW);
		expect(stats.days).toBe(STATS_DAYS);
		expect(stats.dates).toHaveLength(STATS_DAYS);
		expect(stats.dates.at(-1)).toBe('2026-11-15');
		expect(stats.reading.arrived).toEqual(Array(STATS_DAYS).fill(0));
		expect(stats.reading.byHour).toEqual(Array(24).fill(0));
		expect(stats.sources.total).toBe(0);
		expect(stats.sources.activity).toEqual([]);
		expect(stats.system.fetch.rate).toBeNull();
		expect(stats.topics.top).toEqual([]);
	});

	it('counts days and hours in the user’s time zone', () => {
		// 23:30 UTC on November 14 is 00:30 on November 15 in Berlin.
		const { ids } = feed('late', 1, alice, () => NOW.getTime() - Date.UTC(2026, 10, 14, 23, 30));
		updateItemState(db, alice, ids[0]!, { opened: true }, new Date(Date.UTC(2026, 10, 14, 23, 45)));
		const stats = statsOverview(db, alice, NOW);
		expect(stats.reading.arrived.at(-1)).toBe(1);
		expect(stats.reading.arrived.at(-2)).toBe(0);
		expect(stats.reading.opened.at(-1)).toBe(1);
		expect(stats.reading.byHour[0]).toBe(1);
	});

	it('tells items opened from items only marked read', () => {
		const { ids } = feed('news', 6);
		const hourAgo = new Date(NOW.getTime() - HOUR);
		// Scrolled past (one batch), then the first of them opened after all.
		markItemsRead(db, alice, ids.slice(0, 4), true, new Date(NOW.getTime() - 2 * HOUR));
		updateItemState(db, alice, ids[0]!, { opened: true }, hourAgo);
		// Opened straight away.
		updateItemState(db, alice, ids[4]!, { opened: true }, hourAgo);
		const stats = statsOverview(db, alice, NOW);
		expect(stats.reading.totals).toMatchObject({ arrived: 6, opened: 2, markedRead: 3 });
		expect(stats.reading.byHour[12]).toBe(2);
		expect(stats.sources.activity[0]).toMatchObject({
			items: 6,
			read: 5,
			opened: 2,
			openedShare: 2 / 6
		});
	});

	it('leaves out what happened before the period', () => {
		feed('old', 2, alice, (i) => (STATS_DAYS + 2 + i) * DAY);
		const stats = statsOverview(db, alice, NOW);
		expect(stats.reading.totals.arrived).toBe(0);
		expect(stats.sources.activity).toEqual([]);
		expect(stats.sources.total).toBe(1);
	});

	it('gives a source’s Hype and Signal share once it has enough scored items', () => {
		const loud = feed('loud', MIN_SOURCE_ITEMS);
		loud.ids.forEach((id, i) => scores(id, i < 4 ? 0.8 : 0.2, 0.1));
		const quiet = feed('quiet', MIN_SOURCE_ITEMS - 1);
		quiet.ids.forEach((id) => scores(id, 0.9, 0.9));
		const stats = statsOverview(db, alice, NOW);
		const byTitle = Object.fromEntries(stats.sources.activity.map((s) => [s.title, s]));
		expect(byTitle.loud).toMatchObject({ scored: 5, hypeShare: 0.8, signalShare: 0 });
		expect(byTitle.quiet).toMatchObject({ scored: 4, hypeShare: null, openedShare: null });
	});

	it('counts sources by status, paused apart, and the snapshot fetch rate', () => {
		const ok = feed('ok', 1);
		const dead = feed('dead', 1);
		const sleepy = feed('sleepy', 1);
		const paused = feed('paused', 1);
		setStatus(dead.sourceId, 'dead');
		setStatus(sleepy.sourceId, 'hibernating');
		setStatus(paused.sourceId, 'failing');
		db.update(subscriptions)
			.set({ paused: true })
			.where(eq(subscriptions.id, paused.subscriptionId))
			.run();
		void ok;
		const stats = statsOverview(db, alice, NOW);
		expect(stats.sources).toMatchObject({
			total: 4,
			paused: 1,
			byStatus: { ok: 1, dead: 1, hibernating: 1, failing: 0 }
		});
		expect(stats.sources.dead.map((s) => s.title)).toEqual(['dead']);
		// Both addresses, so the user can check whether the source is really gone.
		expect(stats.sources.dead[0]).toMatchObject({ url: 'https://dead.test/feed', siteUrl: null });
		expect(stats.sources.failing.map((s) => s.paused)).toEqual([true]);
		expect(stats.system.fetch).toEqual({ active: 3, healthy: 2, rate: 2 / 3 });
	});

	it('finds rising and falling keywords by publish date, and topics', () => {
		// AI: 4 items this week, 0 the week before. Crypto: 0 this week, 3 the week before.
		const { ids } = feed('mixed', 7, alice, (i) => (i < 4 ? i * DAY : (8 + i) * DAY));
		for (const id of ids.slice(0, 4)) assignKeywords(db, alice, id, ['AI'], NOW);
		for (const id of ids.slice(4)) assignKeywords(db, alice, id, ['Crypto'], NOW);
		const topicId = db.insert(topics).values({ userId: alice, name: 'Tech' }).returning().get().id;
		db.update(keywords).set({ topicId }).where(eq(keywords.userId, alice)).run();

		const stats = statsOverview(db, alice, NOW);
		expect(stats.topics.top.map((k) => [k.name, k.items])).toEqual([
			['AI', 4],
			['Crypto', 3]
		]);
		expect(stats.topics.rising.map((k) => k.name)).toEqual(['AI']);
		expect(stats.topics.falling.map((k) => k.name)).toEqual(['Crypto']);
		expect(stats.topics.topics).toEqual([{ name: 'Tech', items: 7 }]);
	});

	it('counts pipeline runs and AI spend per day, and only the user’s own', () => {
		const { ids } = feed('news', 2);
		const finished = new Date(NOW.getTime() - HOUR);
		db.insert(itemPipeline)
			.values([
				{ userId: alice, itemId: ids[0]!, status: 'done', finishedAt: finished },
				{ userId: alice, itemId: ids[1]!, status: 'queued' }
			])
			.run();
		recordAiCall(db, {
			callId: 'c1',
			userIds: [alice],
			stage: 'summary',
			itemId: ids[0]!,
			kind: 'model',
			model: 'm',
			tokensIn: 1,
			tokensOut: 1,
			costUsd: 0.25,
			at: finished
		});
		recordAiCall(db, {
			callId: 'c2',
			userIds: [bob],
			stage: 'summary',
			kind: 'model',
			model: 'm',
			tokensIn: 1,
			tokensOut: 1,
			costUsd: 5,
			at: finished
		});
		const stats = statsOverview(db, alice, NOW);
		expect(stats.system.pipeline.done.at(-1)).toBe(1);
		expect(stats.system.pipeline.waiting).toBe(1);
		expect(stats.system.costs.perDay.at(-1)).toBeCloseTo(0.25);
		expect(stats.system.costs.spentUsd).toBeCloseTo(0.25);
	});
});

describe('unsubscribeDead', () => {
	it('removes the user’s dead sources only, keeps starred items and the other subscriber', () => {
		const dead = feed('dead', 2);
		const alive = feed('alive', 1);
		const bobs = feed('dead', 1, bob);
		setStatus(dead.sourceId, 'dead');
		updateItemState(db, alice, dead.ids[0]!, { starred: true }, NOW);

		const removed = unsubscribeDead(db, alice, [
			dead.subscriptionId,
			alive.subscriptionId,
			bobs.subscriptionId
		]);
		expect(removed).toEqual(['dead']);
		const left = db
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.all()
			.map((s) => s.id);
		expect(left.sort()).toEqual([alive.subscriptionId, bobs.subscriptionId].sort());
		const aliceItems = db
			.select({ itemId: userItems.itemId })
			.from(userItems)
			.where(eq(userItems.userId, alice))
			.all()
			.map((r) => r.itemId);
		expect(aliceItems).toContain(dead.ids[0]);
		expect(aliceItems).not.toContain(dead.ids[1]);
	});
});

describe('opening an item', () => {
	const state = (itemId: string) =>
		db
			.select({ readAt: userItems.readAt, openedAt: userItems.openedAt })
			.from(userItems)
			.where(and(eq(userItems.userId, alice), eq(userItems.itemId, itemId)))
			.get()!;

	it('keeps the first open and the first read, and survives marking unread', () => {
		const { ids } = feed('news', 1);
		const id = ids[0]!;
		const scrolled = new Date(NOW.getTime() - 3 * HOUR);
		const first = new Date(NOW.getTime() - 2 * HOUR);
		markItemsRead(db, alice, [id], true, scrolled);
		expect(updateItemState(db, alice, id, { opened: true }, first)).toBe(true);
		expect(state(id)).toEqual({ readAt: scrolled, openedAt: first });

		updateItemState(db, alice, id, { opened: true }, NOW);
		expect(state(id).openedAt).toEqual(first);

		updateItemState(db, alice, id, { read: false }, NOW);
		expect(state(id)).toEqual({ readAt: null, openedAt: first });
		updateItemState(db, alice, id, { opened: true }, NOW);
		expect(state(id)).toEqual({ readAt: NOW, openedAt: first });
	});

	it('is only the user’s own', () => {
		const { ids } = feed('news', 1);
		expect(updateItemState(db, bob, ids[0]!, { opened: true }, NOW)).toBe(false);
		expect(state(ids[0]!).openedAt).toBeNull();
	});
});
