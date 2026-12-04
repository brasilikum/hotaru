// The devices that get a user's push notifications (SI-583): one Web Push subscription each.
// docs/notifications.md
import { and, desc, eq, ne } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { pushDevices } from '../db/schema.ts';

/** A device as the user sees it. The endpoint and keys stay on the server. */
export interface PushDevice {
	id: string;
	label: string;
	createdAt: Date;
	lastUsedAt: Date | null;
}

/** What a push needs to reach a device. Server-side only. */
export interface PushTarget {
	id: string;
	/** For messages: "Safari on iPhone". */
	label?: string;
	endpoint: string;
	p256dh: string;
	auth: string;
}

export interface DeviceRegistration {
	/** The browser's PushSubscription, as its toJSON() gives it. */
	endpoint: string;
	keys: { p256dh: string; auth: string };
	label?: string;
}

const MAX_LABEL = 100;
const MAX_DEVICES = 20;

/** The address is another account's device, and nothing shows this is the same browser. */
export class PushDeviceConflict extends Error {
	constructor(
		message = 'Another account gets notifications on this browser. Sign in there and turn them off first.'
	) {
		super(message);
		this.name = 'PushDeviceConflict';
	}
}

export class PushEndpointError extends Error {
	constructor(message = 'That isn’t a push service address.') {
		super(message);
		this.name = 'PushEndpointError';
	}
}

/**
 * Whether a push may go to this address: https only. PUSH_TEST_ENDPOINT_ORIGIN lets one local
 * http origin through, for the e2e tests' fake push service; never set it in production.
 */
export function allowedPushEndpoint(endpoint: string, env = process.env): boolean {
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return false;
	}
	if (endpoint.length > 2048 || url.username || url.password) return false;
	if (url.protocol === 'https:') return true;
	return Boolean(env.PUSH_TEST_ENDPOINT_ORIGIN) && url.origin === env.PUSH_TEST_ENDPOINT_ORIGIN;
}

const columns = {
	id: pushDevices.id,
	label: pushDevices.label,
	createdAt: pushDevices.createdAt,
	lastUsedAt: pushDevices.lastUsedAt
};

/**
 * Registers this browser for the user's pushes, or updates it. The same browser registered again
 * (another account signed in) takes its row over, so one browser never gets two accounts' pushes.
 * Throws PushEndpointError for an address a push may not go to, PushDeviceConflict for another
 * account's device when nothing shows it's this browser.
 */
export function registerDevice(
	db: Db,
	userId: string,
	input: DeviceRegistration,
	/** The device this browser registered before, from its signed cookie. */
	browserDeviceId?: string | null
): PushDevice {
	if (!allowedPushEndpoint(input.endpoint)) throw new PushEndpointError();
	const label = input.label?.trim().slice(0, MAX_LABEL) || 'Browser';
	const values = { userId, endpoint: input.endpoint, ...input.keys, label };
	return db.transaction((tx) => {
		// Another account's device moves over only when it's provably this browser: the same keys
		// (the same subscription), or the device this browser's cookie names.
		const existing = tx
			.select({
				id: pushDevices.id,
				userId: pushDevices.userId,
				p256dh: pushDevices.p256dh,
				auth: pushDevices.auth
			})
			.from(pushDevices)
			.where(eq(pushDevices.endpoint, input.endpoint))
			.get();
		if (
			existing &&
			existing.userId !== userId &&
			existing.id !== browserDeviceId &&
			!(existing.p256dh === input.keys.p256dh && existing.auth === input.keys.auth)
		)
			throw new PushDeviceConflict();
		const device = tx
			.insert(pushDevices)
			.values(values)
			.onConflictDoUpdate({
				target: pushDevices.endpoint,
				set: { userId, ...input.keys, label, updatedAt: new Date() }
			})
			.returning(columns)
			.get();
		// A user's oldest devices go when there are too many: browsers that were never removed.
		const extra = tx
			.select({ id: pushDevices.id })
			.from(pushDevices)
			.where(eq(pushDevices.userId, userId))
			.orderBy(desc(pushDevices.updatedAt))
			.offset(MAX_DEVICES)
			.limit(1000)
			.all();
		for (const { id } of extra) tx.delete(pushDevices).where(eq(pushDevices.id, id)).run();
		return device;
	}, IMMEDIATE);
}

/** The user's devices, most recently registered first. */
export function listDevices(db: Db, userId: string): PushDevice[] {
	return db
		.select(columns)
		.from(pushDevices)
		.where(eq(pushDevices.userId, userId))
		.orderBy(desc(pushDevices.createdAt))
		.all();
}

/** Removes one of the user's devices. False when it isn't theirs or doesn't exist. */
export function removeDevice(db: Db, userId: string, deviceId: string): boolean {
	return (
		db
			.delete(pushDevices)
			.where(and(eq(pushDevices.id, deviceId), eq(pushDevices.userId, userId)))
			.run().changes > 0
	);
}

/** Where the user's pushes go: every device, or one. */
export function pushTargets(db: Db, userId: string, deviceId?: string): PushTarget[] {
	return db
		.select({
			id: pushDevices.id,
			label: pushDevices.label,
			endpoint: pushDevices.endpoint,
			p256dh: pushDevices.p256dh,
			auth: pushDevices.auth
		})
		.from(pushDevices)
		.where(and(eq(pushDevices.userId, userId), deviceId ? eq(pushDevices.id, deviceId) : undefined))
		.all();
}

export function hasPushDevices(db: Db, userId: string): boolean {
	return Boolean(
		db.select({ id: pushDevices.id }).from(pushDevices).where(eq(pushDevices.userId, userId)).get()
	);
}

/** The push service took a push for the device. */
export function markDeviceUsed(db: Db, deviceId: string, now: Date) {
	db.update(pushDevices).set({ lastUsedAt: now }).where(eq(pushDevices.id, deviceId)).run();
}

/** The push service says the subscription is gone (404, 410): the browser unsubscribed. */
export function forgetDevice(db: Db, deviceId: string) {
	db.delete(pushDevices).where(eq(pushDevices.id, deviceId)).run();
}

/**
 * Removes the browser's device when it belongs to another account than the one now signed in:
 * a session that ran out, then someone else signed in without signing out. Returns whether it did.
 */
export function releaseForeignDevice(db: Db, deviceId: string, userId: string): boolean {
	return (
		db
			.delete(pushDevices)
			.where(and(eq(pushDevices.id, deviceId), ne(pushDevices.userId, userId)))
			.run().changes > 0
	);
}
