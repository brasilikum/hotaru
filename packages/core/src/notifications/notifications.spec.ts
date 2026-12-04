import { eq } from 'drizzle-orm';
import { createECDH } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/client.ts';
import { instanceSettings, pushDevices, userItems } from '../db/schema.ts';
import { streamEvents } from '../events.ts';
import { testServer } from '../feeds/test-server.ts';
import { finishBatch } from '../pipeline/store.ts';
import { addItems, updateItemState } from '../services/items.ts';
import { editSubscription, subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import {
	allowedPushEndpoint,
	listDevices,
	PushDeviceConflict,
	PushEndpointError,
	registerDevice,
	releaseForeignDevice,
	removeDevice
} from './devices.ts';
import { claimItems, itemsPayload, notifiableItems, Notifier } from './notifier.ts';
import { webPushSender, type PushPayload, type PushResult, type PushSender } from './push.ts';
import {
	DEFAULT_NOTIFICATION_SETTINGS,
	notificationSettings,
	updateNotificationSettings
} from './settings.ts';
import { FALLBACK_VAPID_SUBJECT, validVapidSubject, vapidKeys, vapidSubject } from './vapid.ts';

process.env.BETTER_AUTH_SECRET ??= 'notifications-test-secret-notifications-test';

const HOUR = 60 * 60 * 1000;

/** A browser's real P-256 key, so web-push can encrypt for it. */
function browserKeys() {
	const ecdh = createECDH('prime256v1');
	ecdh.generateKeys();
	return {
		p256dh: ecdh.getPublicKey().toString('base64url'),
		auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')
	};
}

let db: Db;
let sqlite: ReturnType<typeof testDb>['sqlite'];
let userId: string;

/** A source the user has followed for a day, so its items aren't a first fetch. */
function followedSource(name: string) {
	const { source, subscription } = subscribe(db, userId, {
		type: 'rss',
		url: `https://${name}.example.test/feed.xml`,
		title: name
	});
	sqlite
		.prepare('update subscriptions set created_at = ? where id = ?')
		.run(Date.now() - 24 * HOUR, subscription.id);
	return { source, subscription };
}

function addItem(sourceId: string, title: string, publishedAt = new Date()) {
	addItems(db, sourceId, [
		{ guid: title, url: `https://example.test/${title}`, title, publishedAt }
	]);
	return (
		sqlite
			.prepare('select id from items where source_id = ? and guid = ?')
			.get(sourceId, title) as {
			id: string;
		}
	).id;
}

function device(endpoint = `https://push.example.test/${crypto.randomUUID()}`) {
	return registerDevice(db, userId, { endpoint, keys: browserKeys(), label: 'Firefox on Mac' });
}

/** A sender that records what it would send and answers as told. */
function fakeSender(answer: (endpoint: string) => PushResult = () => ({ status: 'sent' })) {
	const sent: { endpoint: string; payload: PushPayload }[] = [];
	const send: PushSender = async (target, payload) => {
		sent.push({ endpoint: target.endpoint, payload });
		return answer(target.endpoint);
	};
	return { sent, send };
}

beforeEach(() => {
	({ db, sqlite } = testDb());
	userId = createUser(db, 'reader');
});

describe('settings', () => {
	it('are all off by default', () => {
		expect(notificationSettings(db, userId)).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
		expect(DEFAULT_NOTIFICATION_SETTINGS).toEqual({
			badge: false,
			onlyChosenSources: false,
			minSignal: null
		});
	});

	it('merge, keep the reading preferences, and clear a minimum with null', () => {
		sqlite
			.prepare(
				'insert into user_settings (user_id, preferences) values (?, json(\'{"hideShorts":true}\'))'
			)
			.run(userId);
		updateNotificationSettings(db, userId, { badge: true, minSignal: 0.5 });
		updateNotificationSettings(db, userId, { onlyChosenSources: true });
		expect(notificationSettings(db, userId)).toEqual({
			badge: true,
			onlyChosenSources: true,
			minSignal: 0.5
		});
		updateNotificationSettings(db, userId, { minSignal: null });
		expect(notificationSettings(db, userId).minSignal).toBeNull();
		const stored = sqlite
			.prepare('select preferences from user_settings where user_id = ?')
			.get(userId) as { preferences: string };
		expect(JSON.parse(stored.preferences).hideShorts).toBe(true);
	});
});

describe('VAPID keys', () => {
	it('are made once and kept, the private key encrypted', () => {
		const first = vapidKeys(db, {});
		const again = vapidKeys(db, {});
		expect(again).toEqual(first);
		expect(first.from).toBe('database');
		expect(first.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
		const row = db
			.select({ value: instanceSettings.value })
			.from(instanceSettings)
			.where(eq(instanceSettings.key, 'vapid'))
			.get();
		expect(JSON.stringify(row?.value)).not.toContain(first.privateKey);
	});

	it('come from the environment when both are set', () => {
		const keys = vapidKeys(db, { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' });
		expect(keys).toMatchObject({ publicKey: 'pub', privateKey: 'priv', from: 'env' });
		// One of the two isn't enough: the stored pair.
		expect(vapidKeys(db, { VAPID_PUBLIC_KEY: 'pub' }).from).toBe('database');
	});

	it('are replaced when the stored pair can’t be read any more', () => {
		const first = vapidKeys(db, {});
		sqlite
			.prepare(
				"update instance_settings set value = json_set(value, '$.privateKey', 'v1.broken') where key = 'vapid'"
			)
			.run();
		const log = vi.fn();
		const next = vapidKeys(db, {}, log);
		expect(next.publicKey).not.toBe(first.publicKey);
		expect(log).toHaveBeenCalledOnce();
	});

	it('name a subject the push services accept', () => {
		expect(vapidSubject({ VAPID_SUBJECT: 'mailto:me@example.org' })).toBe('mailto:me@example.org');
		expect(vapidSubject({ ORIGIN: 'https://news.example.org/' })).toBe('https://news.example.org');
		// Apple refuses localhost: a placeholder address instead.
		expect(vapidSubject({ ORIGIN: 'http://localhost:4173' })).toBe(FALLBACK_VAPID_SUBJECT);
		expect(vapidSubject({})).toBe(FALLBACK_VAPID_SUBJECT);
		// A subject Apple answers 403 BadJwtToken for is never used, also when set by hand.
		const log = vi.fn();
		expect(
			vapidSubject(
				{ VAPID_SUBJECT: 'mailto:admin@localhost', ORIGIN: 'https://news.example.org' },
				log
			)
		).toBe('https://news.example.org');
		expect(log).toHaveBeenCalledOnce();
		for (const bad of [
			'mailto:push@hotaru.invalid',
			'mailto:admin@localhost',
			'https://localhost',
			'admin@example.org',
			'http://news.example.org'
		])
			expect(validVapidSubject(bad), bad).toBe(false);
		for (const good of [
			'mailto:me@example.org',
			'https://news.example.org',
			FALLBACK_VAPID_SUBJECT
		])
			expect(validVapidSubject(good), good).toBe(true);
	});
});

describe('devices', () => {
	it('take https addresses only', () => {
		expect(allowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc', {})).toBe(true);
		expect(allowedPushEndpoint('http://push.example.test/abc', {})).toBe(false);
		expect(allowedPushEndpoint('https://user:pw@push.example.test/abc', {})).toBe(false);
		expect(allowedPushEndpoint('not a url', {})).toBe(false);
		expect(
			allowedPushEndpoint('http://127.0.0.1:4196/push/1', {
				PUSH_TEST_ENDPOINT_ORIGIN: 'http://127.0.0.1:4196'
			})
		).toBe(true);
		expect(() =>
			registerDevice(db, userId, { endpoint: 'http://10.0.0.1/', keys: browserKeys() })
		).toThrow(PushEndpointError);
	});

	it('are one per browser; another account takes one over only from the same browser', () => {
		const endpoint = 'https://push.example.test/browser';
		const keys = browserKeys();
		const first = registerDevice(db, userId, { endpoint, keys, label: 'Firefox on Mac' });
		const again = registerDevice(db, userId, { endpoint, keys: browserKeys(), label: 'Firefox' });
		expect(again.id).toBe(first.id);
		expect(listDevices(db, userId)).toHaveLength(1);

		const other = createUser(db, 'other');
		// Someone who only knows the address can't take the device.
		expect(() =>
			registerDevice(db, other, { endpoint, keys: browserKeys(), label: 'Not mine' })
		).toThrow(PushDeviceConflict);
		// The same subscription (its keys), or the browser's own device cookie, can.
		const current = { p256dh: 'p', auth: 'a' };
		registerDevice(db, userId, { endpoint, keys: current });
		registerDevice(db, other, { endpoint, keys: current, label: 'Shared iPad' });
		expect(listDevices(db, userId)).toEqual([]);
		expect(listDevices(db, other).map((d) => d.label)).toEqual(['Shared iPad']);
		registerDevice(db, userId, { endpoint, keys: browserKeys() }, first.id);
		expect(listDevices(db, userId)).toHaveLength(1);
	});

	it('go when another account signs in on the browser', () => {
		const mine = device();
		expect(releaseForeignDevice(db, mine.id, userId)).toBe(false);
		expect(releaseForeignDevice(db, mine.id, createUser(db, 'next'))).toBe(true);
		expect(listDevices(db, userId)).toEqual([]);
	});

	it('are removed only by their owner', () => {
		const mine = device();
		const other = createUser(db, 'other');
		expect(removeDevice(db, other, mine.id)).toBe(false);
		expect(removeDevice(db, userId, mine.id)).toBe(true);
		expect(listDevices(db, userId)).toEqual([]);
	});
});

describe('which items notify', () => {
	it('unread, shown items, not a source’s first fetch or old items, once each', () => {
		const { source } = followedSource('alpha');
		const fresh = addItem(source.id, 'Fresh');
		const old = addItem(source.id, 'Old', new Date(Date.now() - 3 * 24 * HOUR));
		const read = addItem(source.id, 'Read');
		updateItemState(db, userId, read, { read: true });
		const filtered = addItem(source.id, 'Filtered');
		sqlite.prepare("update user_items set gate = 'filtered' where item_id = ?").run(filtered);

		const { source: brandNew } = subscribe(db, userId, {
			type: 'rss',
			url: 'https://new.example.test/feed.xml'
		});
		const firstFetch = addItem(brandNew.id, 'Backlog');

		const now = new Date();
		const all = [fresh, old, read, filtered, firstFetch];
		const claimed = claimItems(db, userId, all, now);
		expect(claimed.sort()).toEqual([...all].sort());
		expect(
			notifiableItems(db, userId, claimed, DEFAULT_NOTIFICATION_SETTINGS, now).map((i) => i.title)
		).toEqual(['Fresh']);
		// Claimed once: running through the pipeline again doesn't notify again.
		expect(claimItems(db, userId, all, now)).toEqual([]);
	});

	it('wait for a failed item’s retry, and count it after the last one', () => {
		const { source } = followedSource('flaky');
		const itemId = addItem(source.id, 'Failed once');
		const setPipeline = (status: string, retries: number) =>
			sqlite
				.prepare(
					'insert into item_pipeline (user_id, item_id, status, retries) values (?, ?, ?, ?) on conflict do update set status = excluded.status, retries = excluded.retries'
				)
				.run(userId, itemId, status, retries);
		const now = new Date();
		setPipeline('failed', 0);
		expect(claimItems(db, userId, [itemId], now)).toEqual([]);
		setPipeline('queued', 1);
		expect(claimItems(db, userId, [itemId], now)).toEqual([]);
		// The retry judged and scored it.
		setPipeline('done', 1);
		expect(claimItems(db, userId, [itemId], now)).toEqual([itemId]);

		const other = addItem(source.id, 'Failed for good');
		sqlite
			.prepare(
				"insert into item_pipeline (user_id, item_id, status, retries) values (?, ?, 'failed', 3)"
			)
			.run(userId, other);
		expect(claimItems(db, userId, [other], now)).toEqual([other]);
	});

	it('only from sources marked "Notify me", when push is limited to them', () => {
		const chosen = followedSource('chosen');
		const other = followedSource('other');
		editSubscription(db, userId, chosen.subscription.id, { notify: true });
		const ids = [addItem(chosen.source.id, 'From chosen'), addItem(other.source.id, 'From other')];
		const settings = { ...DEFAULT_NOTIFICATION_SETTINGS, onlyChosenSources: true };
		expect(notifiableItems(db, userId, ids, settings, new Date()).map((i) => i.title)).toEqual([
			'From chosen'
		]);
		expect(
			notifiableItems(db, userId, ids, DEFAULT_NOTIFICATION_SETTINGS, new Date())
		).toHaveLength(2);
	});

	it('with at least the minimum Signal, best first; no scores fail a minimum', () => {
		const { source } = followedSource('scored');
		const strong = addItem(source.id, 'Strong');
		const middling = addItem(source.id, 'Middling');
		const weak = addItem(source.id, 'Weak');
		const unscored = addItem(source.id, 'Unscored');
		const setSignal = (id: string, signal: number) =>
			sqlite.prepare('update user_items set signal = ? where item_id = ?').run(signal, id);
		setSignal(strong, 0.9);
		setSignal(middling, 0.6);
		setSignal(weak, 0.2);
		const ids = [weak, unscored, middling, strong];
		const titles = (minSignal: number | null) =>
			notifiableItems(
				db,
				userId,
				ids,
				{ ...DEFAULT_NOTIFICATION_SETTINGS, minSignal },
				new Date()
			).map((i) => i.title);
		expect(titles(0.5)).toEqual(['Strong', 'Middling']);
		expect(titles(null)).toEqual(['Strong', 'Middling', 'Weak', 'Unscored']);
	});

	it('make one push: the item for one, the stream for several', () => {
		const one = itemsPayload(
			[{ itemId: 'a/1', title: 'A', sourceId: 's1', sourceTitle: 'One' }],
			4
		);
		expect(one).toMatchObject({ count: 1, url: '/items/a%2F1', sourceTitle: 'One', badge: 4 });
		const several = itemsPayload([
			{ itemId: '1', title: 'A', sourceId: 's1', sourceTitle: 'One' },
			{ itemId: '2', title: 'B', sourceId: 's2', sourceTitle: 'Two' },
			{ itemId: '3', title: 'C', sourceId: 's1', sourceTitle: 'One' },
			{ itemId: '4', title: 'D'.repeat(500), sourceId: 's3', sourceTitle: 'Three' }
		]);
		expect(several).toMatchObject({
			count: 4,
			url: '/',
			sourceTitle: null,
			sources: ['s1', 's2', 's3']
		});
		expect(several.items).toHaveLength(3);
		expect('badge' in several).toBe(false);
	});
});

describe('the notifier', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('groups a user’s ready items over the window into one push per device', async () => {
		vi.useFakeTimers();
		const { source: a } = followedSource('alpha');
		const { source: b } = followedSource('beta');
		device();
		device();
		updateNotificationSettings(db, userId, { badge: true });
		const { sent, send } = fakeSender();
		const notifier = new Notifier(db, { windowMs: 60_000, send, log: () => {} });
		notifier.start();

		const first = [addItem(a.id, 'One'), addItem(a.id, 'Two')];
		streamEvents.emit('ready', { userId, itemIds: first });
		await vi.advanceTimersByTimeAsync(30_000);
		expect(sent).toEqual([]);
		streamEvents.emit('ready', { userId, itemIds: [addItem(b.id, 'Three')] });
		await vi.advanceTimersByTimeAsync(30_000);
		await notifier.stop();

		expect(sent).toHaveLength(2);
		expect(sent[0]!.payload).toMatchObject({
			kind: 'items',
			count: 3,
			url: '/',
			badge: 3
		});
		expect(sent[0]!.payload.sources).toHaveLength(2);
		const used = db.select({ lastUsedAt: pushDevices.lastUsedAt }).from(pushDevices).all();
		expect(used.every((d) => d.lastUsedAt !== null)).toBe(true);
	});

	it('waits for the pipeline: an item that finishes its batch notifies', async () => {
		const { source } = followedSource('alpha');
		device();
		const { sent, send } = fakeSender();
		const notifier = new Notifier(db, { windowMs: 60_000, send, log: () => {} });
		notifier.start();
		const itemId = addItem(source.id, 'Through the pipeline');
		// Arriving isn't enough while a pipeline runs: only leaving it is.
		await notifier.flushAll();
		expect(sent).toEqual([]);

		const batch = sqlite
			.prepare(
				"insert into pipeline_batches (id, item_count, status) values ('b1', 1, 'running') returning id"
			)
			.get() as { id: string };
		sqlite
			.prepare(
				"insert into item_pipeline (user_id, item_id, status, batch_id) values (?, ?, 'running', ?)"
			)
			.run(userId, itemId, batch.id);
		finishBatch(db, batch.id, new Date());
		await notifier.stop();
		expect(sent.map((s) => s.payload.items[0]?.title)).toEqual(['Through the pipeline']);
	});

	it('uses arrivals when no pipeline runs', async () => {
		const { source } = followedSource('alpha');
		device();
		const { sent, send } = fakeSender();
		const notifier = new Notifier(db, { send, useArrivals: () => true, log: () => {} });
		notifier.start();
		addItem(source.id, 'Arrived');
		await notifier.stop();
		expect(sent.map((s) => s.payload.url)).toHaveLength(1);
	});

	it('forgets devices whose subscription is over and keeps the others', async () => {
		const { source } = followedSource('alpha');
		device('https://push.example.test/gone');
		device('https://push.example.test/expired');
		device('https://push.example.test/flaky');
		device('https://push.example.test/fine');
		const { send } = fakeSender((endpoint) =>
			endpoint.endsWith('/gone')
				? { status: 'gone', httpStatus: 410 }
				: endpoint.endsWith('/expired')
					? { status: 'gone', httpStatus: 404 }
					: endpoint.endsWith('/flaky')
						? { status: 'failed', error: 'HTTP 503' }
						: { status: 'sent' }
		);
		const notifier = new Notifier(db, { send, log: () => {} });
		notifier.add(userId, [addItem(source.id, 'News')]);
		const outcome = await notifier.flush(userId);
		expect(outcome).toMatchObject({ sent: 1, removed: 2, failed: 1 });
		expect(outcome.results.find((r) => r.status === 'failed')).toMatchObject({
			label: 'Firefox on Mac',
			reason: 'HTTP 503'
		});
		expect(listDevices(db, userId)).toHaveLength(2);
	});

	it('sends nothing for users without devices, or when nothing passes', async () => {
		const { source } = followedSource('alpha');
		const { sent, send } = fakeSender();
		const notifier = new Notifier(db, { send, log: () => {} });
		notifier.add(userId, [addItem(source.id, 'Nobody listens')]);
		expect(await notifier.flush(userId)).toMatchObject({ sent: 0, removed: 0, failed: 0 });

		device();
		updateNotificationSettings(db, userId, { minSignal: 0.75 });
		notifier.add(userId, [addItem(source.id, 'Unscored')]);
		await notifier.flush(userId);
		expect(sent).toEqual([]);
		// It was considered: it never notifies later.
		const row = db.select({ at: userItems.notifiedAt }).from(userItems).all();
		expect(row.filter((r) => r.at !== null)).toHaveLength(1);
	});

	it('sends a test to every device or one', async () => {
		const one = device();
		device();
		const { sent, send } = fakeSender();
		const notifier = new Notifier(db, { send, log: () => {} });
		const log = vi.fn();
		const logged = new Notifier(db, { send, log });
		expect(await logged.test(userId)).toMatchObject({ sent: 2, removed: 0, failed: 0 });
		expect(await notifier.test(userId, one.id)).toMatchObject({ sent: 1, removed: 0, failed: 0 });
		// Each test logs every device's answer, without its address.
		expect(log).toHaveBeenCalledTimes(2);
		expect(log.mock.calls[0]![0]).toMatch(
			/^test push to device .+ \(push\.example\.test\): no answer$/
		);
		expect(sent[0]!.payload).toMatchObject({ kind: 'test', url: '/settings/notifications' });
		expect('badge' in sent[0]!.payload).toBe(false);
	});
});

describe('sending a push', () => {
	let server: Awaited<ReturnType<typeof testServer>>;
	const received: { url: string; headers: IncomingMessage['headers']; bytes: number }[] = [];
	const record =
		(status: number, body = '') =>
		(req: IncomingMessage, res: ServerResponse) => {
			const chunks: Buffer[] = [];
			req.on('data', (c: Buffer) => chunks.push(c));
			req.on('end', () => {
				received.push({
					url: req.url ?? '',
					headers: req.headers,
					bytes: Buffer.concat(chunks).length
				});
				res.writeHead(status).end(body);
			});
		};
	beforeAll(async () => {
		server = await testServer({
			'/ok': record(201),
			'/gone': record(410),
			'/busy': record(503),
			'/apple': record(403, '{"reason":"BadJwtToken"}')
		});
	});
	afterAll(() => server.close());

	const target = (path: string) => ({
		id: 'd',
		endpoint: server.url(path),
		...browserKeys()
	});
	const payload: PushPayload = {
		kind: 'test',
		count: 0,
		items: [],
		sources: [],
		sourceTitle: null,
		url: '/'
	};

	it('encrypts and signs it, and tells a gone subscription from a failure', async () => {
		const env = { PUSH_TEST_ENDPOINT_ORIGIN: new URL(server.url('/')).origin };
		const send = webPushSender(db, env);
		expect(await send(target('/ok'), payload)).toEqual({ status: 'sent', httpStatus: 201 });
		expect(await send(target('/gone'), payload)).toMatchObject({ status: 'gone', httpStatus: 410 });
		expect(await send(target('/busy'), payload)).toMatchObject({
			status: 'failed',
			httpStatus: 503
		});
		// The push service's own reason, as Apple gives it.
		expect(await send(target('/apple'), payload)).toMatchObject({
			status: 'failed',
			httpStatus: 403,
			reason: 'BadJwtToken'
		});
		const first = received[0]!;
		expect(first.headers['content-encoding']).toBe('aes128gcm');
		expect(first.headers.authorization).toMatch(/^vapid t=.+, k=.+$/);
		expect(first.headers.ttl).toBe('86400');
		expect(first.headers.topic).toBe('hotaru-test');
		// A test is something someone waits for: no holding it back.
		expect(first.headers.urgency).toBe('high');
		expect(first.bytes).toBeGreaterThan(100);
	});

	it('never goes to a private address', async () => {
		const send = webPushSender(db, {});
		expect(await send(target('/ok'), payload)).toMatchObject({ status: 'failed' });
	});
});
