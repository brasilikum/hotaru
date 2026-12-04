/**
 * Makes Hotaru installable and keeps the app's own files (JS, CSS, fonts, icons) in a cache,
 * so the shell starts fast. Pages and the API always go to the network: they need the
 * session, and stale reading data is worse than an honest offline error.
 *
 * A new version takes over at once (SI-580): it doesn't wait until every tab of the old one is
 * closed, and it takes control of the open pages. app.html reloads such a page once, so a page
 * never runs on one version's HTML and another's files. A worker that waited let a window stay
 * on the old version after a deploy, with a page that didn't respond to any click.
 *
 * It also shows push notifications for new items and sets the app badge (SI-583): see the end.
 */
import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { self as sw } from '$app/service-worker';
import { isPushPayload, notificationText, safePath } from '../lib/notifications/text.ts';

const CACHE = `hotaru-${version}`;
/** Launch screens (iOS reads one at install) and social cards (for crawlers) stay out. */
const UNCACHED = ['/splash/', '/social/'];
const ASSETS = new Set(
	[...immutable, ...assets]
		.map((file) => file.path)
		.filter((path) => !UNCACHED.some((prefix) => path.startsWith(prefix)))
);

sw.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll([...ASSETS]))
			.then(() => sw.skipWaiting())
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((k) => caches.delete(k))))
			.then(() => sw.clients.claim())
	);
});

sw.addEventListener('fetch', (event) => {
	const url = new URL(event.request.url);
	if (event.request.method !== 'GET' || url.origin !== sw.location.origin) return;
	if (!ASSETS.has(url.pathname)) return;
	// This version's cache only: never a file another version cached under the same path.
	event.respondWith(
		caches
			.open(CACHE)
			.then((cache) => cache.match(url.pathname))
			.then((hit) => hit ?? fetch(event.request))
	);
});

// Push notifications (SI-583, docs/notifications.md). Every push shows a notification: browsers
// take a silent push as abuse (Safari ends the subscription), so there is no badge-only push.

/** The app badge, where the browser has one (installed Chromium apps, Safari, iOS from the Home Screen). */
async function setBadge(count: number) {
	const nav = sw.navigator as WorkerNavigator & {
		setAppBadge?: (count?: number) => Promise<void>;
		clearAppBadge?: () => Promise<void>;
	};
	try {
		if (count > 0) await nav.setAppBadge?.(count);
		else await nav.clearAppBadge?.();
	} catch {
		// No permission for the badge (iOS asks with notifications): the notification still shows.
	}
}

async function showPush(data: PushMessageData | null) {
	let payload: unknown;
	try {
		payload = data?.json();
	} catch {
		payload = undefined;
	}
	if (!isPushPayload(payload)) {
		// A push from a newer or older server: say something rather than nothing.
		await sw.registration.showNotification('New items in Hotaru', {
			tag: 'hotaru-items',
			icon: '/icons/icon-192.png',
			data: { kind: 'items', count: 0, sources: [], sourceTitle: null, url: '/' }
		});
		return;
	}
	const tag = payload.kind === 'test' ? 'hotaru-test' : 'hotaru-items';
	// Folding into the notification on screen is a nicety: nothing in it may stop this one.
	let previous: Notification | undefined;
	try {
		[previous] = await sw.registration.getNotifications({ tag });
	} catch {
		previous = undefined;
	}
	let text: ReturnType<typeof notificationText>;
	try {
		text = notificationText(payload, previous?.data);
	} catch {
		text = notificationText(payload);
	}
	await sw.registration.showNotification(text.title, {
		body: text.body,
		tag: text.tag,
		icon: '/icons/icon-192.png',
		data: text.data,
		// A notification that replaces one on screen alerts again: there's something new in it.
		renotify: Boolean(previous)
	} as NotificationOptions);
	if (typeof payload.badge === 'number') await setBadge(payload.badge);
	if (payload.kind === 'test') await tellPages({ type: 'hotaru:push-shown', kind: payload.kind });
}

/** Tells the open pages, such as Settings → Notifications after a test, that a push was shown. */
async function tellPages(message: unknown) {
	try {
		for (const client of await sw.clients.matchAll({ type: 'window', includeUncontrolled: true }))
			client.postMessage(message);
	} catch {
		// Nobody listens: nothing lost.
	}
}

sw.addEventListener('push', (event) => {
	// Every push must end in a notification: a push without one counts as silent, and Safari ends
	// the subscription after a few. Whatever went wrong above, say something.
	event.waitUntil(
		showPush(event.data).catch(() =>
			sw.registration.showNotification('New items in Hotaru', {
				tag: 'hotaru-items',
				icon: '/icons/icon-192.png',
				data: { kind: 'items', count: 0, sources: [], sourceTitle: null, url: '/' }
			})
		)
	);
});

/** Focuses a window of the app on the page, or opens one. */
async function openPage(path: string) {
	const href = new URL(path, sw.location.origin).href;
	const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
	const same = windows.find((client) => client.url === href);
	if (same) {
		await same.focus();
		return;
	}
	const open = windows.find((client) => new URL(client.url).origin === sw.location.origin);
	if (open) {
		const focused = await open.focus();
		try {
			// Only a page this worker controls can be navigated from here.
			if (await focused.navigate(href)) return;
		} catch {
			// Not controlled: the app's layout navigates when it hears this.
		}
		focused.postMessage({ type: 'hotaru:navigate', url: path });
		return;
	}
	await sw.clients.openWindow(href);
}

sw.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const data = event.notification.data as { url?: unknown } | null;
	event.waitUntil(openPage(safePath(data?.url)));
});
