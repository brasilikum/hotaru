import { eq } from 'drizzle-orm';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, sources, subscriptions } from '../db/schema.ts';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { HostPool } from '../feeds/pool.ts';
import { refreshSource, type RefreshOptions } from '../feeds/refresh.ts';
import { rss, testServer } from '../feeds/test-server.ts';
import { addItems } from '../services/items.ts';
import { subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { dueSources, refreshForUser, refreshOnce, Scheduler } from './scheduler.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date('2026-11-12T12:00:00Z');
let status = 200;
let server: Awaited<ReturnType<typeof testServer>>;

// A feed that posts daily: 10 items, the newest yesterday.
const daily = rss(
	Array.from({ length: 10 }, (_, i) => ({
		guid: `d${i}`,
		title: `Day ${i}`,
		date: new Date(now.getTime() - (i + 1) * DAY).toUTCString()
	}))
);

beforeAll(async () => {
	server = await testServer({
		'/daily': (_req, res: ServerResponse) => {
			if (status !== 200) return res.writeHead(status).end();
			res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(daily);
		},
		'/slow': (_req, res: ServerResponse) => {
			setTimeout(
				() => res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(daily),
				50
			);
		}
	});
});
afterAll(() => server.close());

let db: Db;
let alice: string;
let bob: string;
const refresh: RefreshOptions = {
	dispatcher: unrestrictedDispatcher(),
	pool: new HostPool({ hostSpacingMs: 0 }),
	now: () => now,
	schedule: { random: () => 0 }
};
const source = (id: string) => db.select().from(sources).where(eq(sources.id, id)).get()!;

beforeEach(() => {
	status = 200;
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

describe('scheduling after a fetch', () => {
	it('learns the posting rate and plans the next fetch', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/daily') });
		await refreshSource(db, s.id, refresh);
		expect(source(s.id)).toMatchObject({
			status: 'ok',
			fetchIntervalSeconds: 8 * 3600,
			nextFetchAt: new Date(now.getTime() + 8 * HOUR)
		});
	});

	it('backs off on failures and declares the source dead after ten', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/daily') });
		status = 500;
		await refreshSource(db, s.id, refresh);
		await refreshSource(db, s.id, refresh);
		expect(source(s.id)).toMatchObject({
			status: 'failing',
			consecutiveFailures: 2,
			fetchIntervalSeconds: 30 * 60
		});

		db.update(sources).set({ consecutiveFailures: 9 }).where(eq(sources.id, s.id)).run();
		await refreshSource(db, s.id, refresh);
		expect(source(s.id)).toMatchObject({ status: 'dead', consecutiveFailures: 10 });

		// A dead source that answers again comes back.
		status = 200;
		await refreshSource(db, s.id, refresh);
		expect(source(s.id)).toMatchObject({ status: 'ok', consecutiveFailures: 0 });
	});

	it('lets a source hibernate when its newest post is older than 90 days', async () => {
		const { source: s } = subscribe(db, alice, { type: 'rss', url: server.url('/daily') });
		await refreshSource(db, s.id, { ...refresh, now: () => new Date(now.getTime() + 100 * DAY) });
		expect(source(s.id)).toMatchObject({ status: 'hibernating', fetchIntervalSeconds: 7 * 86_400 });
	});
});

describe('dueSources', () => {
	it('returns sources that are due or never fetched, and followed by someone who hasn’t paused them', () => {
		const never = subscribe(db, alice, { type: 'rss', url: 'https://never.test/feed' }).source;
		const due = subscribe(db, alice, { type: 'rss', url: 'https://due.test/feed' }).source;
		const later = subscribe(db, alice, { type: 'rss', url: 'https://later.test/feed' }).source;
		const paused = subscribe(db, alice, { type: 'rss', url: 'https://paused.test/feed' });
		const orphan = subscribe(db, bob, { type: 'rss', url: 'https://orphan.test/feed' });

		db.update(sources)
			.set({ nextFetchAt: new Date(now.getTime() - HOUR) })
			.where(eq(sources.id, due.id))
			.run();
		db.update(sources)
			.set({ nextFetchAt: new Date(now.getTime() + HOUR) })
			.where(eq(sources.id, later.id))
			.run();
		db.update(subscriptions)
			.set({ paused: true })
			.where(eq(subscriptions.id, paused.subscription.id))
			.run();
		db.delete(subscriptions).where(eq(subscriptions.id, orphan.subscription.id)).run();

		expect(dueSources(db, now, 10)).toEqual([never.id, due.id]);
		expect(dueSources(db, now, 1)).toEqual([never.id]);

		// Paused by one user, followed by another: still fetched.
		subscribe(db, bob, { type: 'rss', url: 'https://paused.test/feed' });
		expect(dueSources(db, now, 10)).toContain(paused.source.id);
	});
});

describe('Scheduler', () => {
	it('fetches due sources on a tick, then waits until they are due again', async () => {
		const a = subscribe(db, alice, { type: 'rss', url: server.url('/daily') }).source;
		const logs: string[] = [];
		const scheduler = new Scheduler(db, { refresh, now: () => now, log: (m) => logs.push(m) });

		const results = await scheduler.tick();
		expect(results).toMatchObject([{ sourceId: a.id, outcome: 'updated', newItems: 10 }]);
		expect(logs).toContain('fetched 1 sources: 10 new items, 0 failed');
		expect(await scheduler.tick()).toEqual([]);
	});

	it('prunes old item content once a day', async () => {
		const s = subscribe(db, alice, { type: 'rss', url: 'https://old.test/feed' }).source;
		db.update(sources)
			.set({ nextFetchAt: new Date(now.getTime() + DAY) })
			.where(eq(sources.id, s.id))
			.run();
		addItems(db, s.id, [
			{
				guid: 'old',
				title: 'Old',
				content: '<p>x</p>',
				publishedAt: new Date(now.getTime() - 100 * DAY)
			}
		]);
		const logs: string[] = [];
		const scheduler = new Scheduler(db, { refresh, now: () => now, log: (m) => logs.push(m) });
		await scheduler.tick();
		expect(logs).toEqual(['pruned the content of 1 old items']);
		expect(db.select({ content: items.content }).from(items).get()?.content).toBeNull();
	});

	it('starts and stops', () => {
		const scheduler = new Scheduler(db, { refresh, now: () => now, log: () => {} });
		scheduler.start();
		expect(scheduler.running).toBe(true);
		scheduler.stop();
		expect(scheduler.running).toBe(false);
	});
});

describe('refreshOnce and refreshForUser', () => {
	it('joins a fetch that is already running instead of starting another', async () => {
		const s = subscribe(db, alice, { type: 'rss', url: server.url('/slow') }).source;
		const first = refreshOnce(db, s.id, refresh);
		expect(dueSources(db, now, 10)).toEqual([]);
		expect(refreshOnce(db, s.id, refresh)).toBe(first);
		await first;
		expect(server.hits['/slow']).toBe(1);
	});

	it('refreshes only sources the user follows', async () => {
		const s = subscribe(db, alice, { type: 'rss', url: server.url('/daily') }).source;
		expect(await refreshForUser(db, bob, s.id, refresh)).toBeUndefined();
		expect(await refreshForUser(db, alice, s.id, refresh)).toMatchObject({ outcome: 'updated' });
	});
});
