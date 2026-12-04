// The unread count on the installed app's icon while the app is open (SI-583). A push sets it
// when the app is closed (service-worker/index.ts). docs/notifications.md
import { api } from '#lib/stream/stream.svelte.ts';
import { UNREAD_CHANGED } from './events.ts';

type BadgeNavigator = Navigator & {
	setAppBadge?: (count?: number) => Promise<void>;
	clearAppBadge?: () => Promise<void>;
};

/** Whether this browser can put a count on the app's icon. */
export function badgeSupported(): boolean {
	return typeof navigator !== 'undefined' && 'setAppBadge' in navigator;
}

async function show(count: number) {
	const nav = navigator as BadgeNavigator;
	try {
		if (count > 0) await nav.setAppBadge?.(count);
		else await nav.clearAppBadge?.();
	} catch {
		// iOS: no notification permission, no badge.
	}
}

/** How long to wait after a change before counting: reading through a stream changes it often. */
const SETTLE_MS = 1000;

/**
 * Keeps the badge on the unread count while the page is open: at the start, when the page comes
 * back into view, and after reads and arrivals. Off, it clears the badge. Returns the cleanup.
 */
export function syncBadge(on: boolean): () => void {
	if (!badgeSupported()) return () => {};
	if (!on) {
		void show(0);
		return () => {};
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const count = () => {
		clearTimeout(timer);
		timer = setTimeout(async () => {
			try {
				await show((await api.stream({ unread: true, limit: 1 })).unreadCount);
			} catch {
				// Offline: the next change or wake-up counts again.
			}
		}, SETTLE_MS);
	};
	const onVisible = () => {
		if (document.visibilityState === 'visible') count();
	};
	count();
	document.addEventListener('visibilitychange', onVisible);
	window.addEventListener(UNREAD_CHANGED, count);
	return () => {
		clearTimeout(timer);
		document.removeEventListener('visibilitychange', onVisible);
		window.removeEventListener(UNREAD_CHANGED, count);
	};
}
