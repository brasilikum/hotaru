// Push notifications for new items (SI-583). Items that left the AI pipeline (stored, judged and
// scored) are collected per user for a short window, then one grouped push goes to each of the
// user's devices: "5 new items from 3 sources". docs/notifications.md
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { itemPipeline, items, sources, subscriptions, userItems } from '../db/schema.ts';
import { PIPELINE_MAX_RETRIES } from '../pipeline/store.ts';
import { streamEvents, type ItemsArrived, type ItemsReady } from '../events.ts';
import { unreadCount, unreadInStream } from '../services/items.ts';
import { forgetDevice, hasPushDevices, markDeviceUsed, pushTargets } from './devices.ts';
import { clip, webPushSender, type PushPayload, type PushResult, type PushSender } from './push.ts';
import { notificationSettings, type NotificationSettings } from './settings.ts';

/** The push service's host, for logs: web.push.apple.com, fcm.googleapis.com. */
export function pushHost(endpoint: string): string {
	try {
		return new URL(endpoint).host;
	} catch {
		return 'unknown host';
	}
}

/** How long new items are collected before one push goes out. */
export const DEFAULT_WINDOW_MS = 90_000;

/** PUSH_BATCH_WINDOW_SECONDS, when it's a number from 1 to 3600: the window, else the default. */
export function windowFromEnv(env: Record<string, string | undefined> = process.env): number {
	const seconds = Number(env.PUSH_BATCH_WINDOW_SECONDS);
	return Number.isFinite(seconds) && seconds >= 1 && seconds <= 3600
		? seconds * 1000
		: DEFAULT_WINDOW_MS;
}
/** Items published longer ago than this never notify: a new source's archive, an import. */
export const MAX_ITEM_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * Items that arrive this soon after the user followed their source never notify: the first
 * fetch of a new source brings what it already had.
 */
export const FIRST_FETCH_MS = 10 * 60 * 1000;
/** Items collected per user per window, at most. More in one window still make one push. */
const MAX_PENDING = 1000;
const MAX_SAMPLE = 3;
const MAX_SOURCES = 20;

export interface NotifierOptions {
	windowMs?: number;
	send?: PushSender;
	now?: () => Date;
	log?: (message: string) => void;
	/**
	 * Whether to act on arrivals instead of the pipeline's `ready` events: when no pipeline runs,
	 * items never leave it. Default: never.
	 */
	useArrivals?: () => boolean;
}

export interface NotifiableItem {
	itemId: string;
	title: string;
	sourceId: string;
	sourceTitle: string;
}

export interface PushOutcome {
	/** Devices that got the push. */
	sent: number;
	/** Devices forgotten: their subscription was over. */
	removed: number;
	failed: number;
	/** Each device's answer from its push service, for the test button and the log. */
	results: DeviceResult[];
}

export interface DeviceResult {
	deviceId: string;
	label: string;
	/** sent: the push service took it (2xx). gone: the subscription is over, the device was removed. */
	status: 'sent' | 'gone' | 'failed';
	/** The push service's HTTP status, when it answered. */
	httpStatus: number | null;
	/** What it said, such as Apple's "BadJwtToken". Null when it gave nothing. */
	reason: string | null;
}

/**
 * Marks the items as considered for a push and returns those that weren't yet: an item notifies at
 * most once, also when it runs through the pipeline again. An item that failed in the pipeline
 * and will be retried stays unclaimed: the retry judges and scores it, then it counts.
 */
export function claimItems(db: Db, userId: string, itemIds: string[], now: Date): string[] {
	if (!itemIds.length) return [];
	return db.transaction((tx) => {
		const claimed: string[] = [];
		for (let i = 0; i < itemIds.length; i += 500) {
			const rows = tx
				.update(userItems)
				.set({ notifiedAt: now })
				.where(
					and(
						eq(userItems.userId, userId),
						inArray(userItems.itemId, itemIds.slice(i, i + 500)),
						isNull(userItems.notifiedAt),
						sql`not exists (select 1 from ${itemPipeline} where ${itemPipeline.userId} = ${userItems.userId} and ${itemPipeline.itemId} = ${userItems.itemId} and (${itemPipeline.status} in ('queued', 'running') or (${itemPipeline.status} = 'failed' and ${itemPipeline.retries} < ${PIPELINE_MAX_RETRIES})))`
					)
				)
				.returning({ itemId: userItems.itemId })
				.all();
			claimed.push(...rows.map((row) => row.itemId));
		}
		return claimed;
	}, IMMEDIATE);
}

/**
 * Which of these items a push may name: unread items the stream shows (see unreadInStream), new
 * enough, not from a source's first fetch, and within the user's settings: only sources marked
 * "Notify me", a minimum Signal. Best first: highest Signal, then newest.
 */
export function notifiableItems(
	db: Db,
	userId: string,
	itemIds: string[],
	settings: NotificationSettings,
	now: Date
): NotifiableItem[] {
	if (!itemIds.length) return [];
	const found: (NotifiableItem & { signal: number | null; publishedAt: Date })[] = [];
	for (let i = 0; i < itemIds.length; i += 500) {
		found.push(
			...db
				.select({
					itemId: items.id,
					title: items.title,
					sourceId: sources.id,
					sourceTitle: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
					signal: userItems.signal,
					publishedAt: userItems.publishedAt
				})
				.from(userItems)
				.innerJoin(items, eq(items.id, userItems.itemId))
				.innerJoin(sources, eq(sources.id, items.sourceId))
				.innerJoin(
					subscriptions,
					and(
						eq(subscriptions.sourceId, items.sourceId),
						eq(subscriptions.userId, userItems.userId)
					)
				)
				.where(
					and(
						unreadInStream(db, userId),
						inArray(userItems.itemId, itemIds.slice(i, i + 500)),
						gte(userItems.publishedAt, new Date(now.getTime() - MAX_ITEM_AGE_MS)),
						sql`${userItems.createdAt} >= ${subscriptions.createdAt} + ${FIRST_FETCH_MS}`,
						settings.onlyChosenSources ? eq(subscriptions.notify, true) : undefined,
						// Items without scores fail a minimum, as in the stream's bounds (docs/scores.md).
						settings.minSignal !== null ? gte(userItems.signal, settings.minSignal) : undefined
					)
				)
				.orderBy(desc(userItems.publishedAt))
				.all()
		);
	}
	return found
		.sort(
			(a, b) =>
				(b.signal ?? -1) - (a.signal ?? -1) || b.publishedAt.getTime() - a.publishedAt.getTime()
		)
		.map(({ itemId, title, sourceId, sourceTitle }) => ({ itemId, title, sourceId, sourceTitle }));
}

/** The push for a group of items: the item itself for one, the stream for several. */
export function itemsPayload(found: NotifiableItem[], badge?: number): PushPayload {
	const sourceIds = [...new Set(found.map((item) => item.sourceId))];
	const first = found[0];
	return {
		kind: 'items',
		count: found.length,
		items: found.slice(0, MAX_SAMPLE).map((item) => ({ id: item.itemId, title: clip(item.title) })),
		sources: sourceIds.slice(0, MAX_SOURCES),
		sourceTitle: sourceIds.length === 1 && first ? clip(first.sourceTitle, 80) : null,
		url: found.length === 1 && first ? `/items/${encodeURIComponent(first.itemId)}` : '/',
		...(badge === undefined ? {} : { badge })
	};
}

/**
 * Collects the items that are ready for a push, per user, and sends one grouped push per user
 * and window. One process runs it, with the pipeline (ADR-0001).
 */
export class Notifier {
	readonly #db: Db;
	readonly #windowMs: number;
	readonly #send: PushSender;
	readonly #now: () => Date;
	readonly #log: (message: string) => void;
	readonly #useArrivals: () => boolean;
	readonly #pending = new Map<string, { itemIds: Set<string>; timer: NodeJS.Timeout }>();
	readonly #flushing = new Set<Promise<unknown>>();
	#started = false;

	readonly #onReady = (event: ItemsReady) => {
		if (!this.#useArrivals()) this.add(event.userId, event.itemIds);
	};
	readonly #onArrived = (event: ItemsArrived) => {
		if (event.itemIds && this.#useArrivals()) this.add(event.userId, event.itemIds);
	};

	constructor(db: Db, options: NotifierOptions = {}) {
		this.#db = db;
		this.#windowMs = options.windowMs ?? windowFromEnv();
		this.#send = options.send ?? webPushSender(db);
		this.#now = options.now ?? (() => new Date());
		this.#log = options.log ?? ((message) => console.info(`[push] ${message}`));
		this.#useArrivals = options.useArrivals ?? (() => false);
	}

	/** Listens for items that are ready. */
	start() {
		if (this.#started) return;
		this.#started = true;
		streamEvents.on('ready', this.#onReady);
		streamEvents.on('items', this.#onArrived);
	}

	/** Stops listening. Items still collected are sent first. */
	async stop() {
		this.#started = false;
		streamEvents.off('ready', this.#onReady);
		streamEvents.off('items', this.#onArrived);
		await this.flushAll();
	}

	/**
	 * Collects a user's ready items. The first ones open the window; when it ends, they all go
	 * in one push. Users without a device are skipped at once.
	 */
	add(userId: string, itemIds: string[]) {
		if (!itemIds.length) return;
		let pending = this.#pending.get(userId);
		if (!pending) {
			if (!hasPushDevices(this.#db, userId)) return;
			const timer = setTimeout(() => this.#track(this.flush(userId)), this.#windowMs);
			timer.unref();
			pending = { itemIds: new Set(), timer };
			this.#pending.set(userId, pending);
		}
		for (const id of itemIds) {
			if (pending.itemIds.size >= MAX_PENDING) break;
			pending.itemIds.add(id);
		}
	}

	/** Sends the user's collected items now, as one push. */
	async flush(userId: string): Promise<PushOutcome> {
		const pending = this.#pending.get(userId);
		this.#pending.delete(userId);
		if (!pending) return { sent: 0, removed: 0, failed: 0, results: [] };
		clearTimeout(pending.timer);
		try {
			const now = this.#now();
			const claimed = claimItems(this.#db, userId, [...pending.itemIds], now);
			const settings = notificationSettings(this.#db, userId);
			const found = notifiableItems(this.#db, userId, claimed, settings, now);
			if (!found.length) return { sent: 0, removed: 0, failed: 0, results: [] };
			const badge = settings.badge ? unreadCount(this.#db, userId) : undefined;
			return await this.#deliver(userId, itemsPayload(found, badge));
		} catch (error) {
			this.#log(`couldn’t send the push for user ${userId}: ${(error as Error).message}`);
			return { sent: 0, removed: 0, failed: 1, results: [] };
		}
	}

	/** Sends everything collected now: for shutdown and tests. */
	async flushAll() {
		await Promise.all([...this.#pending.keys()].map((userId) => this.flush(userId)));
		await Promise.all([...this.#flushing]);
	}

	/** A test notification to the user's devices, or one of them. */
	async test(userId: string, deviceId?: string): Promise<PushOutcome> {
		const settings = notificationSettings(this.#db, userId);
		return this.#deliver(
			userId,
			{
				kind: 'test',
				count: 0,
				items: [],
				sources: [],
				sourceTitle: null,
				url: '/settings/notifications',
				...(settings.badge ? { badge: unreadCount(this.#db, userId) } : {})
			},
			deviceId
		);
	}

	async #deliver(userId: string, payload: PushPayload, deviceId?: string): Promise<PushOutcome> {
		const outcome: PushOutcome = { sent: 0, removed: 0, failed: 0, results: [] };
		const targets = pushTargets(this.#db, userId, deviceId);
		const results = await Promise.all(
			targets.map(async (target) => [target, await this.#safeSend(target, payload)] as const)
		);
		for (const [target, result] of results) {
			const httpStatus = 'httpStatus' in result ? (result.httpStatus ?? null) : null;
			const reason =
				result.status === 'failed'
					? (result.reason ?? (httpStatus === null ? result.error : null))
					: result.status === 'gone'
						? (result.reason ?? null)
						: null;
			outcome.results.push({
				deviceId: target.id,
				label: target.label ?? 'Device',
				status: result.status,
				httpStatus,
				reason
			});
			// One line per device and push: the push service's host and answer, never the
			// endpoint (a secret) or the payload. docs/notifications.md#troubleshooting
			const answer = `${httpStatus === null ? 'no answer' : `HTTP ${httpStatus}`}${reason ? ` ${reason}` : ''}`;
			const line = `${payload.kind} push to device ${target.id} (${pushHost(target.endpoint)}): ${answer}`;
			if (result.status === 'sent') {
				markDeviceUsed(this.#db, target.id, this.#now());
				outcome.sent++;
				if (payload.kind === 'test') this.#log(line);
			} else if (result.status === 'gone') {
				forgetDevice(this.#db, target.id);
				outcome.removed++;
				this.#log(`${line}; subscription gone, device removed`);
			} else {
				this.#log(`${line}; failed`);
				outcome.failed++;
			}
		}
		return outcome;
	}

	async #safeSend(target: Parameters<PushSender>[0], payload: PushPayload): Promise<PushResult> {
		try {
			return await this.#send(target, payload);
		} catch (error) {
			return { status: 'failed', error: (error as Error).message };
		}
	}

	#track(promise: Promise<unknown>) {
		this.#flushing.add(promise);
		void promise.finally(() => this.#flushing.delete(promise));
	}
}
