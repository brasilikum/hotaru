/**
 * Pure state changes every client applies the same way (SI-558): pages of the stream, a change
 * to an item made before the server confirms it, and the live events. The web app, the CLI and
 * the TUI keep their own state and run it through these.
 */
import {
	ITEM_LABELS,
	type ChatResponse,
	type ItemLabel,
	type ItemPatchRequest,
	type ItemsEvent,
	type StreamItem,
	type StreamResponse
} from './schemas.ts';

/** The items already loaded and the next page's, without the ones already there. */
export function mergeStreamPage(items: readonly StreamItem[], page: StreamResponse): StreamItem[] {
	const known = new Set(items.map((item) => item.itemId));
	return [...items, ...page.items.filter((item) => !known.has(item.itemId))];
}

/** The labels with `label` turned on or off (SI-545), in the order the server keeps. */
export function toggleLabel(labels: readonly ItemLabel[], label: ItemLabel): ItemLabel[] {
	const next = labels.includes(label) ? labels.filter((l) => l !== label) : [...labels, label];
	return ITEM_LABELS.filter((l) => next.includes(l));
}

type ItemState = Pick<
	StreamItem,
	'readAt' | 'starredAt' | 'vote' | 'voteReason' | 'labels' | 'labeledAt'
>;

/**
 * The item's state as it will be once the server takes `patch`, to show at once. Fields the
 * patch doesn't touch stay. A new vote drops the old reason; `opened` reads the item.
 */
export function applyItemPatch<T extends ItemState>(
	item: T,
	patch: ItemPatchRequest,
	now = new Date().toISOString()
): T {
	const next = { ...item };
	const read = patch.read ?? (patch.opened ? true : undefined);
	if (read !== undefined && Boolean(item.readAt) !== read) next.readAt = read ? now : null;
	if (patch.starred !== undefined && Boolean(item.starredAt) !== patch.starred) {
		next.starredAt = patch.starred ? now : null;
	}
	if (patch.vote !== undefined && patch.vote !== item.vote) {
		next.vote = patch.vote;
		next.voteReason = null;
	}
	if (patch.voteReason !== undefined) next.voteReason = patch.voteReason;
	if (patch.labels !== undefined) {
		next.labels = ITEM_LABELS.filter((l) => patch.labels!.includes(l));
		next.labeledAt = next.labels.length ? now : null;
	}
	return next;
}

/** Items that arrived since a client loaded its stream, after an `items` event. */
export const reduceItemsEvent = (count: number, event: ItemsEvent) => count + event.count;

/** The chat after a `chat` event: each event carries all of it, so it replaces what was there. */
export const reduceChatEvent = (_chat: ChatResponse | null, event: ChatResponse) => event;
