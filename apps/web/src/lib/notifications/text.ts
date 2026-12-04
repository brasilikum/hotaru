// What a push notification says (SI-583). The server sends the facts (packages/core
// notifications/push.ts); the service worker writes the text here, and folds a new push into
// the one still on screen: "5 new items from 3 sources", not five notifications.
// No DOM or SvelteKit imports: the service worker bundles this file. docs/notifications.md

/** The push as the server sends it (PushPayload in packages/core). */
export interface PushPayload {
	kind: 'items' | 'test';
	count: number;
	items: { id: string; title: string }[];
	sources: string[];
	sourceTitle: string | null;
	url: string;
	badge?: number;
}

/** What a shown notification keeps in its `data`, to be folded with the next one. */
export interface NotificationData {
	kind: 'items' | 'test';
	count: number;
	sources: string[];
	sourceTitle: string | null;
	url: string;
}

export interface NotificationText {
	title: string;
	body: string;
	/** One per kind: a new push replaces the old notification of its kind. */
	tag: string;
	data: NotificationData;
}

/** How many item titles a notification lists. */
const LISTED = 3;
const MAX_SOURCES = 20;

const plural = (n: number, word: string) =>
	`${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;

/** Whether a push body is a payload this file understands. */
export function isPushPayload(value: unknown): value is PushPayload {
	const v = value as Partial<PushPayload> | null;
	return (
		typeof v === 'object' &&
		v !== null &&
		(v.kind === 'items' || v.kind === 'test') &&
		typeof v.count === 'number' &&
		Array.isArray(v.items) &&
		Array.isArray(v.sources) &&
		typeof v.url === 'string'
	);
}

/** A tap opens only a page of this app: anything else becomes the stream. */
export function safePath(url: unknown): string {
	return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : '/';
}

/**
 * The notification for a push. `previous` is the data of the notification of the same kind still
 * on screen: its items count too, and a tap then opens the stream.
 */
export function notificationText(
	payload: PushPayload,
	previous?: Partial<NotificationData> | null
): NotificationText {
	if (payload.kind === 'test') {
		return {
			title: 'Notifications work',
			body: 'This is how Hotaru tells you about new items.',
			tag: 'hotaru-test',
			data: {
				kind: 'test',
				count: 0,
				sources: [],
				sourceTitle: null,
				url: safePath(payload.url)
			}
		};
	}

	const before = previous?.kind === 'items' && typeof previous.count === 'number' ? previous : null;
	const count = payload.count + (before?.count ?? 0);
	const sources = [...new Set([...(before?.sources ?? []), ...payload.sources])].slice(
		0,
		MAX_SOURCES
	);
	// One source only when both pushes name the same one.
	const sourceTitle =
		sources.length === 1 && (!before || before.sourceTitle === payload.sourceTitle)
			? payload.sourceTitle
			: null;
	const url = count === 1 ? safePath(payload.url) : '/';
	const data: NotificationData = { kind: 'items', count, sources, sourceTitle, url };
	const tag = 'hotaru-items';

	const first = payload.items[0];
	if (count === 1 && first) {
		return { title: first.title, body: payload.sourceTitle ?? 'New in your stream', tag, data };
	}

	const from =
		sourceTitle ??
		(sources.length >= MAX_SOURCES ? `${MAX_SOURCES}+ sources` : plural(sources.length, 'source'));
	const listed = payload.items.slice(0, LISTED).map((item) => item.title);
	const more = count - listed.length;
	return {
		title: `${plural(count, 'new item')} from ${from}`,
		body: [
			...listed,
			...(more > 0 && listed.length ? [`and ${more.toLocaleString('en')} more`] : [])
		].join('\n'),
		tag,
		data
	};
}
