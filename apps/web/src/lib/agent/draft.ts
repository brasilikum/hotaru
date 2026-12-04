/**
 * The agent chat message being written, kept for this tab (SI-581): a reload, into a new version
 * or after a new service worker took over, doesn't lose it. Session storage: it ends with the tab,
 * and another tab writes its own message. Per user, so whoever signs in next in the same tab
 * doesn't see it.
 */
const key = (user: string) => `hotaru:chat-draft:${user}`;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;

const session = (): Storage | undefined =>
	typeof sessionStorage === 'undefined' ? undefined : sessionStorage;

export function readDraft(user: string, storage = session()): string {
	try {
		return storage?.getItem(key(user)) ?? '';
	} catch {
		return '';
	}
}

/** Keeps the message, or forgets it once it's empty (sent or cleared). */
export function keepDraft(user: string, text: string, storage = session()) {
	try {
		if (text) storage?.setItem(key(user), text);
		else storage?.removeItem(key(user));
	} catch {
		// Storage off or full: the message just doesn't outlive the page.
	}
}
