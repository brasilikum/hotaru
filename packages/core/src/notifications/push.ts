// Sending one Web Push (SI-583): web-push encrypts the payload and signs the request with the
// VAPID key; undici sends it, through the dispatcher that refuses private addresses, since the
// address comes from the user's browser. docs/notifications.md
import { fetch } from 'undici';
import webpush from 'web-push';
import type { Db } from '../db/client.ts';
import { isPrivateAddress, publicDispatcher, unrestrictedDispatcher } from '../feeds/http.ts';
import type { PushTarget } from './devices.ts';
import { vapidKeys } from './vapid.ts';

/** What the service worker gets. It writes the notification's text (service-worker/push.ts). */
export interface PushPayload {
	kind: 'items' | 'test';
	/** New items in this push. */
	count: number;
	/** Up to three of them, best first: the notification names them. */
	items: { id: string; title: string }[];
	/** The sources of all of them, by id (at most 20), so grouped notifications count sources. */
	sources: string[];
	/** The source's name when every item is from one source. */
	sourceTitle: string | null;
	/** Where a tap goes: the item, or the stream for several. */
	url: string;
	/** The unread count for the app icon, when the badge is on. */
	badge?: number;
}

/**
 * sent: the push service took it. gone: the subscription is over (404, 410), forget the device.
 * failed: anything else; the device stays.
 */
export type PushResult =
	| { status: 'sent'; httpStatus?: number }
	| { status: 'gone'; httpStatus: number; reason?: string }
	| { status: 'failed'; error: string; httpStatus?: number; reason?: string };

/**
 * What a push service said was wrong, from its answer's body: Apple sends {"reason":"BadJwtToken"},
 * FCM and Mozilla a short text or JSON message. Clipped, single line; never contains our secrets.
 */
export function pushServiceReason(body: string): string | undefined {
	const text = body.trim();
	if (!text) return undefined;
	try {
		const json = JSON.parse(text) as { reason?: unknown; message?: unknown; error?: unknown };
		const said = json.reason ?? json.message ?? json.error;
		if (typeof said === 'string' && said) return clip(said.replace(/\s+/g, ' '), 120);
		if (said && typeof said === 'object' && 'message' in said)
			return clip(String((said as { message: unknown }).message).replace(/\s+/g, ' '), 120);
	} catch {
		// Plain text.
	}
	return clip(text.replace(/\s+/g, ' '), 120);
}

export type PushSender = (target: PushTarget, payload: PushPayload) => Promise<PushResult>;

/** How long a push service keeps a push for a device that's offline: a day. */
const TTL_SECONDS = 24 * 60 * 60;
const TIMEOUT_MS = 15_000;
/** Text of a title or name in a payload: a push carries at most about 4 KB. */
const MAX_TEXT = 140;

export const clip = (text: string, max = MAX_TEXT) =>
	text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** The sender that goes to the real push services. */
export function webPushSender(db: Db, env = process.env): PushSender {
	return async (target, payload) => {
		const keys = vapidKeys(db, env);
		let details: ReturnType<typeof webpush.generateRequestDetails>;
		try {
			details = webpush.generateRequestDetails(
				{ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
				JSON.stringify(payload),
				{
					vapidDetails: keys,
					TTL: TTL_SECONDS,
					// A test is something the user waits for: iOS may hold back a "normal" push for a
					// while (low power), so it goes as "high".
					urgency: payload.kind === 'test' ? 'high' : 'normal',
					// A device that was offline gets only the newest push of a kind, not a pile.
					topic: payload.kind === 'test' ? 'hotaru-test' : 'hotaru-items'
				}
			);
		} catch (error) {
			return { status: 'failed', error: `Couldn’t encrypt the push: ${(error as Error).message}` };
		}
		const url = new URL(details.endpoint);
		const testOrigin = env.PUSH_TEST_ENDPOINT_ORIGIN;
		const local = Boolean(testOrigin) && url.origin === testOrigin;
		// The dispatcher checks names as they resolve; an address written as an IP isn't looked up.
		if (!local && isPrivateAddress(url.hostname.replace(/^\[|\]$/g, '')))
			return { status: 'failed', error: `${url.hostname} is a private address.` };
		try {
			const res = await fetch(details.endpoint, {
				method: details.method,
				headers: details.headers as Record<string, string>,
				body: details.body ?? undefined,
				dispatcher: local ? unrestrictedDispatcher() : publicDispatcher(),
				redirect: 'error',
				signal: AbortSignal.timeout(TIMEOUT_MS)
			});
			if (res.ok) {
				await res.body?.cancel();
				return { status: 'sent', httpStatus: res.status };
			}
			const reason = pushServiceReason(await res.text().catch(() => ''));
			if (res.status === 404 || res.status === 410)
				return { status: 'gone', httpStatus: res.status, reason };
			return {
				status: 'failed',
				httpStatus: res.status,
				reason,
				error: `The push service answered HTTP ${res.status}${reason ? ` ${reason}` : ''}.`
			};
		} catch (error) {
			return {
				status: 'failed',
				error: `Couldn’t reach the push service: ${(error as Error).message}`
			};
		}
	};
}
