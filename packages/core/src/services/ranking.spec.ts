// The "For you" order (SI-542): the formula in SQL and in TypeScript, paging, and that a changed
// weight counts at once. docs/ranking.md
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, userItems, userSettings } from '../db/schema.ts';
import {
	addItems,
	cursorAfter,
	decodeCursor,
	encodeCursor,
	stream,
	type StreamOptions
} from './items.ts';
import { assignKeywords, getKeyword, listKeywords, updateKeyword } from './keywords.ts';
import { updateReadingPreferences } from './preferences.ts';
import {
	DEFAULT_RANKING_SETTINGS,
	rankBreakdown,
	rankingSettings,
	rankKeyOf,
	updateRankingSettings,
	type RankingSettings
} from './ranking.ts';
import { editSubscription, subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const HOUR = 3_600_000;

let db: Db;
let alice: string;

interface Seed {
	title: string;
	hoursAgo: number;
	keywords?: string[];
	signal?: number | null;
	facts?: number | null;
	hype?: number | null;
}

/** Items of one source; returns their IDs by title. */
function seed(entries: Seed[], feed = 'a', userId = alice) {
	const { source, subscription } = subscribe(db, userId, {
		type: 'rss',
		url: `https://example.test/${feed}`
	});
	addItems(
		db,
		source.id,
		entries.map((entry) => ({
			guid: `${feed}-${entry.title}`,
			title: entry.title,
			publishedAt: new Date(NOW.getTime() - entry.hoursAgo * HOUR)
		}))
	);
	const ids: Record<string, string> = {};
	for (const entry of entries) {
		const id = db
			.select({ id: items.id })
			.from(items)
			.where(eq(items.guid, `${feed}-${entry.title}`))
			.get()!.id;
		ids[entry.title] = id;
		db.update(userItems)
			.set({ signal: entry.signal ?? null, facts: entry.facts ?? null, hype: entry.hype ?? null })
			.where(and(eq(userItems.userId, userId), eq(userItems.itemId, id)))
			.run();
		if (entry.keywords) assignKeywords(db, userId, id, entry.keywords, NOW);
	}
	return { ids, subscriptionId: subscription.id };
}

const keywordId = (name: string) => listKeywords(db, alice).find((k) => k.name === name)!.id;

const forYou = (options: StreamOptions = {}) =>
	stream(db, alice, { sort: 'foryou', limit: 100, ...options }, NOW);

const titles = (options: StreamOptions = {}) => forYou(options).map((entry) => entry.title);

/** Every page of the For you order, two at a time, through encoded cursors. */
function pages(options: StreamOptions = {}) {
	const seen: string[] = [];
	let after: StreamOptions['after'];
	for (let page = 0; page < 20; page++) {
		const entries = forYou({ ...options, after, limit: 2 });
		seen.push(...entries.map((entry) => entry.title));
		if (entries.length < 2) break;
		after = decodeCursor(encodeCursor(cursorAfter(entries.at(-1)!, 'foryou')));
	}
	return seen;
}

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
});

describe('settings', () => {
	it('defaults, stores, and leaves values out of range as they were', () => {
		expect(rankingSettings(db, alice)).toEqual(DEFAULT_RANKING_SETTINGS);
		expect(updateRankingSettings(db, alice, { keywords: 2.5, halfLifeHours: 48 })).toEqual({
			...DEFAULT_RANKING_SETTINGS,
			keywords: 2.5,
			halfLifeHours: 48
		});
		const kept = updateRankingSettings(db, alice, { hype: 7, facts: -1, halfLifeHours: 1.5 });
		expect(kept).toMatchObject({ hype: 1, facts: 1, halfLifeHours: 48 });
		expect(updateRankingSettings(db, alice, { signal: 0 }).signal).toBe(0);
	});

	it('keeps the other preferences', () => {
		updateReadingPreferences(db, alice, { hideShorts: true });
		updateRankingSettings(db, alice, { source: 2 });
		const stored = db
			.select({ preferences: userSettings.preferences })
			.from(userSettings)
			.where(eq(userSettings.userId, alice))
			.get()!.preferences!;
		expect(stored.hideShorts).toBe(true);
		expect((stored.ranking as RankingSettings).source).toBe(2);
	});
});

describe('the breakdown', () => {
	const entry = {
		keywords: [
			{ weight: 80, paused: false },
			{ weight: 60, paused: false },
			{ weight: -100, paused: true }
		],
		sourceWeight: 2,
		signal: 0.75,
		facts: null,
		hype: 0.9,
		publishedAt: new Date(NOW.getTime() - 12 * HOUR)
	};

	it('has a part per factor, in points, and their sum', () => {
		const rank = rankBreakdown(entry, DEFAULT_RANKING_SETTINGS, NOW);
		// 80 + 60 (the paused −100 doesn't count), in hundreds.
		expect(rank.keywords).toBeCloseTo(1.4);
		expect(rank.source).toBeCloseTo(1); // log2(2)
		expect(rank.signal).toBeCloseTo(0.5);
		expect(rank.facts).toBe(0); // no score: neutral
		expect(rank.hype).toBeCloseTo(-0.8);
		expect(rank.freshness).toBeCloseTo(-0.5); // 12 h of a 24 h half-life
		expect(rank.total).toBeCloseTo(1.4 + 1 + 0.5 - 0.8 - 0.5);
	});

	it('weighs each part with its factor, and keeps keywords within ±2', () => {
		const strong = {
			...entry,
			keywords: [100, 100, 100].map((weight) => ({ weight, paused: false }))
		};
		const settings = { ...DEFAULT_RANKING_SETTINGS, keywords: 0.5, source: 0, halfLifeHours: 6 };
		const rank = rankBreakdown(strong, settings, NOW);
		expect(rank.keywords).toBeCloseTo(1); // 3 clamped to 2, times 0.5
		expect(rank.source).toBe(0);
		expect(rank.freshness).toBeCloseTo(-2);
	});

	it('gives an item dated ahead of now the bonus the order gives it', () => {
		const ahead = { ...entry, publishedAt: new Date(NOW.getTime() + 6 * HOUR) };
		expect(rankBreakdown(ahead, DEFAULT_RANKING_SETTINGS, NOW).freshness).toBeCloseTo(0.25);
	});
});

describe('the For you order', () => {
	beforeEach(() => {
		seed([
			{ title: 'Fresh, nothing known', hoursAgo: 1 },
			{
				title: 'Liked topic',
				hoursAgo: 30,
				keywords: ['Svelte'],
				signal: 0.8,
				facts: 0.7,
				hype: 0.1
			},
			{ title: 'Hype', hoursAgo: 2, signal: 0.2, facts: 0.1, hype: 0.95 },
			{ title: 'Disliked topic', hoursAgo: 3, keywords: ['Crypto'], signal: 0.6 },
			{ title: 'Old and good', hoursAgo: 200, signal: 1, facts: 1, hype: 0 },
			{ title: 'Two topics', hoursAgo: 10, keywords: ['Svelte', 'Crypto'] }
		]);
		seed([{ title: 'Trusted source', hoursAgo: 20, signal: 0.5 }], 'trusted');
		updateKeyword(db, alice, keywordId('Svelte'), { weight: 100 });
		updateKeyword(db, alice, keywordId('Crypto'), { weight: -80 });
		const trusted = subscribe(db, alice, { type: 'rss', url: 'https://example.test/trusted' });
		editSubscription(db, alice, trusted.subscription.id, { weight: 2 });
	});

	it('orders by the rank, best first, the same in SQL and in TypeScript', () => {
		const entries = forYou();
		expect(entries).toHaveLength(7);
		const totals = entries.map((entry) => entry.rank!.total);
		expect(totals).toEqual([...totals].sort((a, b) => b - a));
		for (const entry of entries) {
			expect(
				Math.abs(entry.sortKey! - rankKeyOf(entry, DEFAULT_RANKING_SETTINGS))
			).toBeLessThanOrEqual(1);
		}
		expect(entries.map((e) => e.title)).toEqual([
			'Liked topic', // 2.32 − 1.25
			'Trusted source', // 1 − 0.83
			'Fresh, nothing known', // − 0.04
			'Two topics', // 0.2 − 0.42
			'Disliked topic', // −0.8 + 0.2 − 0.13
			'Hype', // −0.6 − 0.8 − 0.9 − 0.08
			'Old and good' // 3 − 8.33
		]);
	});

	it('doesn’t bury items without scores or keywords', () => {
		expect(titles().indexOf('Fresh, nothing known')).toBeLessThan(titles().indexOf('Hype'));
	});

	it('pages through cursors without repeating or skipping an item', () => {
		expect(pages()).toEqual(titles());
		expect(pages({ unreadOnly: true })).toEqual(titles({ unreadOnly: true }));
	});

	it('counts a changed keyword weight at once (SI-537)', () => {
		expect(titles()[0]).toBe('Liked topic');
		updateKeyword(db, alice, keywordId('Svelte'), { weight: -100 });
		expect(titles().at(0)).toBe('Trusted source');
		expect(titles().indexOf('Liked topic')).toBeGreaterThan(
			titles().indexOf('Fresh, nothing known')
		);
	});

	it('leaves paused keywords out', () => {
		const before = titles().indexOf('Disliked topic');
		updateKeyword(db, alice, keywordId('Crypto'), { paused: true });
		expect(getKeyword(db, alice, keywordId('Crypto'))!.paused).toBe(true);
		expect(titles().indexOf('Disliked topic')).toBeLessThan(before);
		expect(forYou().find((e) => e.title === 'Disliked topic')!.rank!.keywords).toBe(0);
	});

	it('counts a changed source weight at once (SI-538)', () => {
		const trusted = subscribe(db, alice, { type: 'rss', url: 'https://example.test/trusted' });
		editSubscription(db, alice, trusted.subscription.id, { weight: 0.25 });
		expect(titles().indexOf('Trusted source')).toBeGreaterThan(titles().indexOf('Two topics'));
	});

	it('follows the user’s factors', () => {
		// With a week's half-life, the old item rises from last to second: 3 − 1.19.
		updateRankingSettings(db, alice, { halfLifeHours: 168 });
		expect(titles().slice(0, 2)).toEqual(['Liked topic', 'Old and good']);
		// Without keywords, the liked topic loses its keyword's point.
		updateRankingSettings(db, alice, { halfLifeHours: 24 });
		const liked = () => forYou().find((entry) => entry.title === 'Liked topic')!.rank!.total;
		const before = liked();
		updateRankingSettings(db, alice, { keywords: 0 });
		expect(liked()).toBeCloseTo(before - 1);
		expect(forYou().every((entry) => entry.rank!.keywords === 0)).toBe(true);
	});

	it('works with the filters and is per user', () => {
		expect(titles({ keywordId: keywordId('Svelte') })).toEqual(['Liked topic', 'Two topics']);
		const bob = createUser(db, 'bob');
		seed([{ title: 'Bob’s', hoursAgo: 1 }], 'b', bob);
		expect(titles()).not.toContain('Bob’s');
	});

	it('only the For you order carries a rank', () => {
		expect(stream(db, alice, {}, NOW)[0]!.rank).toBeUndefined();
		expect(stream(db, alice, {}, NOW)[0]!.sortKey).toBeNull();
	});

	it('refuses a cursor of another order', () => {
		const [entry] = forYou({ limit: 1 });
		expect(() => stream(db, alice, { after: cursorAfter(entry!, 'foryou') })).toThrow(
			/another order/
		);
	});
});
