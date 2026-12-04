/**
 * Sent on window when the unread count may have changed: items were read or marked unread, or new
 * ones arrived. The app badge (badge.ts) counts again.
 */
export const UNREAD_CHANGED = 'hotaru:unread-changed';

export function unreadChanged() {
	if (typeof window !== 'undefined') window.dispatchEvent(new Event(UNREAD_CHANGED));
}
