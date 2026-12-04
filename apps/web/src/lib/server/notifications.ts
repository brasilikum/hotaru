import { createHmac, timingSafeEqual } from 'node:crypto';
import { authSettings, Notifier, runtime, vapidKeys, notificationSettings } from '@hotaru/core';

/** The cookie that names this browser's push device, so signing out can remove it (SI-583). */
export const PUSH_DEVICE_COOKIE = 'hotaru_push_device';

/** The runtime's notifier, or one just for this call when none runs (CLI, unit tests). */
export function notifier(): Notifier {
	return runtime().notifier ?? new Notifier(runtime().db);
}

/** The settings as the API sends them, with the key a browser subscribes with. */
export function notificationSettingsJson(userId: string) {
	const db = runtime().db;
	return { ...notificationSettings(db, userId), vapidPublicKey: vapidKeys(db).publicKey };
}

const sign = (deviceId: string) =>
	createHmac('sha256', authSettings().secret).update(`push-device:${deviceId}`).digest('base64url');

/** The cookie's value: the device id with a signature, so a browser can't name another's device. */
export function deviceCookieValue(deviceId: string): string {
	return `${deviceId}.${sign(deviceId)}`;
}

/** The device id from the cookie, or null when it's missing or its signature is wrong. */
export function deviceFromCookie(value: string | undefined): string | null {
	if (!value) return null;
	const at = value.lastIndexOf('.');
	if (at < 1) return null;
	const id = value.slice(0, at);
	const given = Buffer.from(value.slice(at + 1));
	const expected = Buffer.from(sign(id));
	return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}
