import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, stories, storyFollows, userItems, userSettings } from '../db/schema.ts';
import { addItems, getItem, stream, updateItemState } from './items.ts';
import { subscribe } from './sources.ts';
import { joinStory, storyItem } from './stories.ts';
import {
	followStory,
	markStorySeen,
	storiesOverview,
	storyMembersQuery,
	storyTimeline,
	STORY_OVERVIEW_DAYS
} from './story-timeline.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let sqlite: ReturnType<typeof testDb>['sqlite'];
let alice: string;
let bob: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

beforeEach(() => {
	({ db, sqlite } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	db.insert(userSettings).values({ userId: alice, timeZone: 'Europe/Berlin' }).run();
});

/** An item of its own feed, which `readers` follow, published `ago` before NOW. */
function item(name: string, ago: number, readers = [alice]) {
	let sourceId = '';
	for (const reader of readers)
		sourceId = subscribe(db, reader, {
			type: 'rss',
			url: `https://${name}.test/feed`,
			title: `${name} feed`
		}).source.id;
	addItems(db, sourceId, [
		{ guid: name, title: `${name} story`, publishedAt: new Date(NOW.getTime() - ago) }
	]);
	return db.select({ id: items.id }).from(items).where(eq(items.guid, name)).get()!.id;
}

/** Puts `itemId` into the story of `into`, as the dedupe stage would, at `at`. */
const join = (itemId: string, into: string, at = NOW) =>
	joinStory(db, itemId, storyItem(db, into)!, 'jev', 0.9, at);

const storyOf = (itemId: string) =>
	db.select({ storyId: items.storyId }).from(items).where(eq(items.id, itemId)).get()!.storyId!;

describe('storyTimeline', () => {
	it('lists the story oldest first, marks the first report, and counts its sources', () => {
		const first = item('first', 5 * HOUR);
		const second = item('second', 3 * HOUR);
		const third = item('third', 1 * HOUR);
		join(second, first);
		join(third, first);
		const timeline = storyTimeline(db, alice, storyOf(first))!;
		expect(timeline.title).toBe('first story');
		expect(timeline.entries.map((e) => e.itemId)).toEqual([first, second, third]);
		expect(timeline.entries.map((e) => e.first)).toEqual([true, false, false]);
		expect(timeline.entries.map((e) => e.match)).toEqual([null, 'jev', 'jev']);
		expect(timeline.sources.map((s) => s.sourceTitle)).toEqual([
			'first feed',
			'second feed',
			'third feed'
		]);
		expect(timeline.following).toBe(false);
		expect(timeline.newCount).toBe(0);
		// The timeline has as many entries as the card's story size.
		expect(getItem(db, alice, first)!.storySize).toBe(timeline.entries.length);
	});

	it('shows only what the user can see: no split items, no other users’ sources', () => {
		const first = item('first', 5 * HOUR, [alice, bob]);
		const second = item('second', 3 * HOUR);
		const bobs = item('bobs', 2 * HOUR, [bob]);
		join(second, first);
		join(bobs, first);
		const storyId = storyOf(first);
		expect(storyTimeline(db, alice, storyId)!.entries.map((e) => e.itemId)).toEqual([
			first,
			second
		]);
		// The stored title is the first item's; a user who can't see it gets their own first.
		updateItemState(db, bob, first, { storySplit: true });
		expect(storyTimeline(db, bob, storyId)!.title).toBe('bobs story');
		// Nothing visible: not in your stream.
		const carol = createUser(db, 'carol');
		expect(storyTimeline(db, carol, storyId)).toBeNull();
		expect(followStory(db, carol, storyId, true, NOW)).toBe(false);
	});
});

describe('following a story', () => {
	it('marks items that joined after you last looked, in the timeline and the stream', () => {
		const first = item('first', 5 * HOUR);
		const second = item('second', 3 * HOUR);
		join(second, first, new Date(NOW.getTime() - 2 * HOUR));
		const storyId = storyOf(first);

		expect(followStory(db, alice, storyId, true, NOW)).toBe(true);
		expect(storyTimeline(db, alice, storyId)!.newCount).toBe(0);

		const third = item('third', 1 * HOUR);
		join(third, first, new Date(NOW.getTime() + HOUR));
		const timeline = storyTimeline(db, alice, storyId)!;
		expect(timeline.following).toBe(true);
		expect(timeline.newCount).toBe(1);
		expect(timeline.entries.find((e) => e.isNew)?.itemId).toBe(third);

		// The stream's card stands for the story and carries the count.
		const card = stream(db, alice, { limit: 10 }).find((row) => row.itemId === first)!;
		expect(card).toMatchObject({ storyId, storyFollowed: true, storyNew: 1 });

		// Looking at the story clears it.
		expect(markStorySeen(db, alice, storyId, new Date(NOW.getTime() + 2 * HOUR))).toBe(true);
		expect(storyTimeline(db, alice, storyId)!.newCount).toBe(0);
		expect(stream(db, alice, { limit: 10 }).find((r) => r.itemId === first)!.storyNew).toBe(0);
	});

	it('is per user, and unfollowing removes it', () => {
		const first = item('first', 5 * HOUR, [alice, bob]);
		const second = item('second', 3 * HOUR, [alice, bob]);
		join(second, first);
		const storyId = storyOf(first);
		followStory(db, alice, storyId, true, NOW);
		expect(storyTimeline(db, bob, storyId)!.following).toBe(false);
		expect(getItem(db, bob, first)!.storyFollowed).toBe(false);
		expect(markStorySeen(db, bob, storyId, NOW)).toBe(false);

		followStory(db, alice, storyId, false, NOW);
		expect(db.select().from(storyFollows).all()).toEqual([]);
	});

	it('keeps the first follow time when following again', () => {
		const first = item('first', 5 * HOUR);
		join(item('second', 3 * HOUR), first);
		const storyId = storyOf(first);
		followStory(db, alice, storyId, true, NOW);
		followStory(db, alice, storyId, true, new Date(NOW.getTime() + DAY));
		expect(storyTimeline(db, alice, storyId)!.followedAt).toEqual(NOW);
	});

	it('goes when the story does', () => {
		const first = item('first', 5 * HOUR);
		join(item('second', 3 * HOUR), first);
		const storyId = storyOf(first);
		followStory(db, alice, storyId, true, NOW);
		db.delete(stories).where(eq(stories.id, storyId)).run();
		expect(db.select().from(storyFollows).all()).toEqual([]);
	});

	it('leaves items of a story you split off alone', () => {
		const first = item('first', 5 * HOUR);
		const second = item('second', 3 * HOUR);
		join(second, first);
		followStory(db, alice, storyOf(first), true, NOW);
		updateItemState(db, alice, second, { storySplit: true });
		expect(getItem(db, alice, second)).toMatchObject({
			storyId: null,
			storyFollowed: false,
			storyNew: 0
		});
	});
});

describe('storiesOverview', () => {
	it('lists the week’s stories of two sources or more by day, the most covered first', () => {
		// Sunday, 13:00 in Berlin. Saturday's story has three sources, Sunday's two and one.
		const big = item('big', DAY + 2 * HOUR);
		join(item('big2', DAY + HOUR), big);
		join(item('big3', DAY), big);
		const small = item('small', 2 * HOUR);
		join(item('small2', HOUR), small);
		const larger = item('larger', 3 * HOUR);
		join(item('larger2', 2 * HOUR), larger);
		join(item('larger3', HOUR), larger);
		// Too old, and alone: left out.
		const old = item('old', (STORY_OVERVIEW_DAYS + 1) * DAY);
		join(item('old2', (STORY_OVERVIEW_DAYS + 1) * DAY - HOUR), old);
		item('alone', HOUR);

		const overview = storiesOverview(db, alice, NOW);
		expect(overview.timeZone).toBe('Europe/Berlin');
		expect(overview.days.map((d) => d.date)).toEqual(['2026-11-15', '2026-11-14']);
		expect(overview.days[0]!.stories.map((s) => s.title)).toEqual(['larger story', 'small story']);
		expect(overview.days[1]!.stories[0]).toMatchObject({
			title: 'big story',
			leadItemId: big,
			size: 3,
			sourceCount: 3,
			unread: 3
		});
		expect(overview.followed).toEqual([]);
	});

	it('puts followed stories with updates first', () => {
		const quiet = item('quiet', 30 * DAY);
		join(item('quiet2', 30 * DAY - HOUR), quiet, new Date(NOW.getTime() - 30 * DAY));
		const busy = item('busy', 40 * DAY);
		join(item('busy2', 40 * DAY - HOUR), busy, new Date(NOW.getTime() - 40 * DAY));
		followStory(db, alice, storyOf(quiet), true, new Date(NOW.getTime() - 20 * DAY));
		followStory(db, alice, storyOf(busy), true, new Date(NOW.getTime() - 20 * DAY));
		join(item('busy3', HOUR), busy, NOW);
		db.update(userItems)
			.set({ readAt: NOW })
			.where(and(eq(userItems.userId, alice), eq(userItems.itemId, busy)))
			.run();

		const { followed } = storiesOverview(db, alice, NOW);
		expect(followed.map((s) => [s.title, s.newCount, s.unread])).toEqual([
			['busy story', 1, 2],
			['quiet story', 0, 2]
		]);
	});
});

describe('storyMembersQuery', () => {
	const plan = (scope: Parameters<typeof storyMembersQuery>[2]) => {
		const { sql, params } = storyMembersQuery(db, alice, scope).toSQL();
		return (sqlite.prepare(`explain query plan ${sql}`).all(...params) as { detail: string }[])
			.map((row) => row.detail)
			.join('\n');
	};

	it.each([
		['one story', { storyIds: ['s'] }],
		['followed stories', { storyIds: ['s', 't'] }]
	])('reads %s from their items, not the whole stream', (_, scope) => {
		const details = plan(scope);
		expect(details).toContain('SEARCH items USING INDEX items_story_idx');
		expect(details).not.toContain('user_items_stream_idx');
	});

	it('reads the week from a range of the stream, without sorting', () => {
		const details = plan({ since: NOW });
		expect(details).toContain('user_items_stream_idx (user_id=? AND published_at>?)');
		expect(details).not.toContain('TEMP B-TREE');
	});
});
