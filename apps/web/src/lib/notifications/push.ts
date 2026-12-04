// Web Push in the browser (SI-583): what this browser can do, and subscribing it with the server's
// VAPID key. The server keeps the subscription as a device (Settings → Notifications).
// docs/notifications.md

/**
 * supported: push works here. install: iOS or iPadOS in a browser tab; push needs Hotaru on the
 * Home Screen. insecure: not https. denied: the user blocked notifications for this site.
 * unsupported: the browser has no Web Push.
 */
export type PushSupport = 'supported' | 'install' | 'insecure' | 'denied' | 'unsupported';

function isIos(): boolean {
	return (
		/iPad|iPhone|iPod/.test(navigator.userAgent) ||
		// iPadOS says it's a Mac.
		(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
	);
}

/** Running as an installed app: from the Home Screen, the Dock or a desktop install. */
export function isInstalled(): boolean {
	return (
		window.matchMedia('(display-mode: standalone)').matches ||
		(navigator as Navigator & { standalone?: boolean }).standalone === true
	);
}

export function pushSupport(): PushSupport {
	if (isIos() && !isInstalled()) return 'install';
	if (!window.isSecureContext) return 'insecure';
	if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
		return 'unsupported';
	if (Notification.permission === 'denied') return 'denied';
	return 'supported';
}

/** "Safari on iPhone": a name for the device list, from the browser's own description. */
export function deviceLabel(
	userAgent = navigator.userAgent,
	touch = navigator.maxTouchPoints
): string {
	const browser = /Edg\//.test(userAgent)
		? 'Edge'
		: /Firefox\/|FxiOS\//.test(userAgent)
			? 'Firefox'
			: /OPR\//.test(userAgent)
				? 'Opera'
				: /Chrome\/|CriOS\//.test(userAgent)
					? 'Chrome'
					: /Safari\//.test(userAgent)
						? 'Safari'
						: 'Browser';
	const system = /iPhone/.test(userAgent)
		? 'iPhone'
		: /iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && touch > 1)
			? 'iPad'
			: /Android/.test(userAgent)
				? 'Android'
				: /Macintosh/.test(userAgent)
					? 'Mac'
					: /Windows/.test(userAgent)
						? 'Windows'
						: /CrOS/.test(userAgent)
							? 'ChromeOS'
							: /Linux/.test(userAgent)
								? 'Linux'
								: null;
	return system ? `${browser} on ${system}` : browser;
}

/** A base64url key as bytes, for applicationServerKey. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
	const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
	const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
	const bytes = new Uint8Array(new ArrayBuffer(raw.length));
	for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
	return bytes;
}

/** Whether a subscription was made with this key. A new server key needs a new subscription. */
export function subscribedWith(subscription: PushSubscription, base64url: string): boolean {
	const key = subscription.options.applicationServerKey;
	if (!key) return false;
	const have = new Uint8Array(key);
	const want = keyBytes(base64url);
	return have.length === want.length && have.every((byte, i) => byte === want[i]);
}

/** The service worker, once it runs. Rejects after a while: in development there may be none. */
async function registration(): Promise<ServiceWorkerRegistration> {
	return Promise.race([
		navigator.serviceWorker.ready,
		new Promise<never>((_, reject) =>
			setTimeout(
				() => reject(new Error('The service worker isn’t running. Reload the page and try again.')),
				10_000
			)
		)
	]);
}

/** This browser's push subscription, if it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
	if (pushSupport() !== 'supported') return null;
	try {
		return await (await registration()).pushManager.getSubscription();
	} catch {
		return null;
	}
}

/**
 * Subscribes this browser with the server's key, or keeps its subscription when it has the key.
 * Ask for permission first, in the click itself: Safari allows it only there.
 */
export async function subscribe(vapidPublicKey: string): Promise<PushSubscription> {
	const pushManager = (await registration()).pushManager;
	const existing = await pushManager.getSubscription();
	if (existing && subscribedWith(existing, vapidPublicKey)) return existing;
	await existing?.unsubscribe();
	return pushManager.subscribe({
		userVisibleOnly: true,
		applicationServerKey: keyBytes(vapidPublicKey)
	});
}

/** Ends this browser's subscription: no push service keeps sending to it. */
export async function unsubscribe(): Promise<void> {
	await (await currentSubscription())?.unsubscribe();
}

/** One device's answer to a test push, as the server sends it. */
export interface TestResult {
	deviceId: string;
	label: string;
	status: 'sent' | 'gone' | 'failed';
	httpStatus: number | null;
	reason: string | null;
}

/**
 * What the test button says: how many push services took it, and for each one that didn't, the
 * device and the service's answer ("Safari on iPhone: HTTP 403 BadJwtToken").
 */
export function testSummary(result: { sent: number; results: TestResult[] }): string {
	const devices = (n: number) => (n === 1 ? 'one device' : `${n} devices`);
	const problems = result.results
		.filter((r) => r.status !== 'sent')
		.map((r) => {
			const answer = [r.httpStatus === null ? null : `HTTP ${r.httpStatus}`, r.reason]
				.filter(Boolean)
				.join(' ');
			return r.status === 'gone'
				? `${r.label}: its subscription has ended, removed (${answer || 'gone'})`
				: `${r.label}: ${answer || 'failed'}`;
		});
	const total = result.results.length || result.sent;
	const head = result.sent
		? problems.length
			? `Sent to ${result.sent} of ${devices(total)}.`
			: `Sent to ${devices(result.sent)}. It can take a few seconds.`
		: 'No device took it.';
	return [head, ...problems].join(' ');
}

/** Brave turns off its push service by default; its error then says only this. */
function isBrave(): boolean {
	return typeof navigator !== 'undefined' && 'brave' in navigator;
}

/**
 * What to tell the user when subscribing failed. Brave answers "Registration failed - push service
 * error" until "Use Google services for push messaging" is on; other browsers' own words stay.
 */
export function subscribeProblem(error: unknown, brave = isBrave()): string | null {
	const message = error instanceof Error ? error.message : String(error ?? '');
	const refused =
		/push service error/i.test(message) ||
		(brave && error instanceof DOMException && error.name === 'AbortError');
	return refused
		? 'The browser’s push service refused. In Brave, open brave://settings/privacy, turn on “Use Google services for push messaging”, restart Brave and turn push on again.'
		: null;
}
