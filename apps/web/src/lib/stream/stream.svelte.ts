import { resolve } from '$app/paths';
import {
	createClient,
	mergeStreamPage,
	toggleLabel,
	type ItemLabel,
	type ItemPatchRequest,
	type ScoreFilter,
	type StreamItem,
	type StreamResponse,
	type StreamSort,
	type VoteReason
} from '@hotaru/sdk';
import { unreadChanged } from '#lib/notifications/events.ts';
import { cursorOf, nowIso } from '#lib/dates.ts';

/** An item's image from the server's image cache (SI-527). */
export const cachedImageSrc = (itemId: string) => resolve('/images/[itemId]', { itemId });

/** What the Raindrop button says for an item's save state (SI-531). */
export function raindropLabel(status: StreamItem['raindropStatus']) {
	if (status === 'saved') return 'Saved to Raindrop';
	if (status === 'saving') return 'Saving to Raindrop…';
	if (status === 'failed') return 'Saving to Raindrop failed. Try again';
	return 'Save to Raindrop';
}

/** The reasons a downvote can give (SI-544), as the "Why?" row offers them. */
export const VOTE_REASON_LABELS: Record<VoteReason, string> = {
	topic: 'Not my topic',
	source: 'Bad source',
	clickbait: 'Clickbait'
};

/**
 * What the vote buttons say (SI-544); aria-pressed tells which is on. A downvote names its
 * reason, if it has one.
 */
export function voteLabels(item: Pick<StreamItem, 'vote' | 'voteReason'>) {
	const reason = item.vote === -1 && item.voteReason ? VOTE_REASON_LABELS[item.voteReason] : null;
	return { up: 'More of this', down: reason ? `Less of this: ${reason}` : 'Less of this' };
}

/** The labels with `label` turned on or off (SI-545), in the order the server keeps. */
export const toggledLabels = (labels: ItemLabel[], label: ItemLabel) => toggleLabel(labels, label);

const percent = (value: number) => `${Math.round(value * 100)} %`;

/**
 * Why the gate filtered an item out of the stream (SI-539), for its card. Null for items it
 * didn't filter, and for items of sources marked "always show", which it never hides.
 */
export function gateNote(
	item: Pick<StreamItem, 'gate' | 'gateReason' | 'worth' | 'alwaysShow'>,
	threshold: number
): string | null {
	if (item.gate !== 'filtered' || item.alwaysShow) return null;
	if (item.gateReason === 'empty') return 'Filtered out: too little text to judge';
	if (item.worth !== null)
		return `Filtered out: worth ${percent(item.worth)}, below your threshold of ${percent(threshold)}`;
	return 'Filtered out';
}

/**
 * After a change to items or the stream (reading, marking unread), the unread count may differ:
 * the app badge counts again (SI-583).
 */
const trackedFetch: typeof fetch = async (input, init) => {
	const res = await fetch(input, init);
	const method = init?.method ?? 'GET';
	if (res.ok && method !== 'GET' && /\/api\/v1\/(items|stream)\b/.test(String(input)))
		unreadChanged();
	return res;
};

/** The browser talks to its own server through the same API the CLI and TUI use. */
export const api = createClient({ baseUrl: '', fetch: trackedFetch });

/** Read marks from scrolling are collected and sent together, at most this often. */
const READ_FLUSH_MS = 1500;

/** The new-items count is asked for at most this often. */
const CHECK_EVERY_MS = 2000;

/**
 * What the stream shows: unread items (the default), all items, the starred ones, or the ones
 * the AI gate filtered out (SI-539).
 */
export type StreamView = 'unread' | 'all' | 'starred' | 'filtered';

/** A tag the stream can be filtered by. */
export interface StreamTag {
	id: string;
	name: string;
}

export interface StreamInit extends StreamResponse {
	view: StreamView;
	/** The tag the stream is filtered by: only items of sources with it. Null: every source. */
	tag: StreamTag | null;
	/** The keyword the stream is filtered by (SI-537): only items with it. Null: every item. */
	keyword: StreamTag | null;
	/** The topic the stream is filtered by (SI-552): items with any of its keywords. Null: every item. */
	topic?: StreamTag | null;
	/** Newest first, or by a score (SI-541). */
	sort: StreamSort;
	/** Bounds on the scores: only items in them. Empty: every item. */
	scores: ScoreFilter;
	/** When the first page was loaded: items that arrive later count as new. */
	loadedAt: string;
}

/**
 * The stream on the page: loaded pages, the user's state changes (applied at once, sent in the
 * background), and the count of items that arrived since the page loaded.
 */
export class StreamState {
	items = $state<StreamItem[]>([]);
	nextCursor = $state<string | null>(null);
	unreadCount = $state(0);
	starredCount = $state(0);
	/** The item just voted down, whose card and reader ask why (SI-544). */
	askingWhy = $state<string | null>(null);
	filteredCount = $state(0);
	view = $state<StreamView>('unread');
	/** Fixed for the life of the page: a new filter is a new page load. */
	readonly tag: StreamTag | null;
	readonly keyword: StreamTag | null;
	readonly topic: StreamTag | null;
	readonly sort: StreamSort;
	readonly scores: ScoreFilter;
	loading = $state(false);
	/** A failed page load or state change, shown until the next success. */
	error = $state<string | null>(null);
	/** Items that arrived since loadedAt. */
	newCount = $state(0);
	/** Epoch ms of the first page (or the last reload). */
	loadedAt: number;

	// Not reactive on purpose: the batch of read marks waiting to be sent.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	#pendingRead = new Set<string>();
	#flushTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(init: StreamInit) {
		this.items = init.items;
		this.nextCursor = init.nextCursor;
		this.unreadCount = init.unreadCount;
		this.starredCount = init.starredCount ?? 0;
		this.filteredCount = init.filteredCount ?? 0;
		this.view = init.view;
		this.tag = init.tag;
		this.keyword = init.keyword;
		this.topic = init.topic ?? null;
		this.sort = init.sort;
		this.scores = init.scores;
		this.loadedAt = Date.parse(init.loadedAt);
	}

	get unreadOnly() {
		return this.view === 'unread';
	}

	/** A page of the current view. */
	#page(cursor?: string | null) {
		return api.stream({
			cursor,
			unread: this.view === 'unread',
			starred: this.view === 'starred',
			filtered: this.view === 'filtered',
			tag: this.tag?.id,
			keyword: this.keyword?.id,
			topic: this.topic?.id,
			sort: this.sort,
			...this.scores
		});
	}

	#take(page: StreamResponse) {
		this.nextCursor = page.nextCursor;
		this.unreadCount = page.unreadCount;
		if (page.starredCount !== undefined) this.starredCount = page.starredCount;
		if (page.filteredCount !== undefined) this.filteredCount = page.filteredCount;
		this.error = null;
	}

	get done() {
		return this.nextCursor === null;
	}

	async loadMore() {
		if (this.loading || this.done) return;
		this.loading = true;
		try {
			const page = await this.#page(this.nextCursor);
			this.items = mergeStreamPage(this.items, page);
			this.#take(page);
		} catch {
			this.error = 'Couldn’t load more items. Check the connection and try again.';
		} finally {
			this.loading = false;
		}
	}

	/**
	 * Starts over from the newest item, e.g. after the "new items" pill or a pull. Read marks still
	 * waiting go out first, so in Unread the items just read are gone from the new first page.
	 */
	async reload() {
		this.loading = true;
		try {
			await this.flush();
			const loadedAt = Date.now();
			const page = await this.#page();
			this.items = page.items;
			this.#take(page);
			this.loadedAt = loadedAt;
			this.newCount = 0;
		} catch {
			this.error = 'Couldn’t load the stream. Check the connection and try again.';
		} finally {
			this.loading = false;
		}
	}

	#checkTimer: ReturnType<typeof setTimeout> | undefined;
	#lastCheck = 0;

	/**
	 * Asks how many items arrived since the page loaded (after a live event or a wake-up).
	 * An import or a busy hour sends many events; this asks at most every two seconds, and
	 * once more after the burst, so the count ends up right without a request per event.
	 */
	checkNew() {
		if (this.#checkTimer) return;
		const wait = Math.max(0, this.#lastCheck + CHECK_EVERY_MS - Date.now());
		this.#checkTimer = setTimeout(async () => {
			this.#lastCheck = Date.now();
			// New items: the app badge counts again.
			unreadChanged();
			try {
				this.newCount = (
					await api.newItems(this.loadedAt, {
						tag: this.tag?.id,
						keyword: this.keyword?.id,
						topic: this.topic?.id,
						...this.scores
					})
				).count;
			} catch {
				// The next event or wake-up asks again.
			} finally {
				this.#checkTimer = undefined;
			}
		}, wait);
	}

	#find(itemId: string) {
		return this.items.find((item) => item.itemId === itemId);
	}

	#setRead(item: StreamItem, read: boolean) {
		if (Boolean(item.readAt) === read) return false;
		item.readAt = read ? nowIso() : null;
		// Filtered items aren't part of the stream's unread count.
		if (!gateNote(item, 0)) this.unreadCount = Math.max(0, this.unreadCount + (read ? -1 : 1));
		return true;
	}

	/** Marks an item read now; the server hears about it with the next batch. */
	markRead(itemId: string) {
		const item = this.#find(itemId);
		if (!item || !this.#setRead(item, true)) return;
		this.#pendingRead.add(itemId);
		this.#flushTimer ??= setTimeout(() => this.flush(), READ_FLUSH_MS);
	}

	/**
	 * The user opened the item, in the reader or as the original (SI-555): a real read, unlike
	 * scrolling past. Sent at once, not with the batch, and it marks the item read too.
	 */
	markOpened(itemId: string) {
		const item = this.#find(itemId);
		if (!item) return;
		const changed = this.#setRead(item, true);
		void this.#patch(itemId, { opened: true }, () => {
			if (changed) this.#setRead(item, false);
		});
	}

	/** Sends the collected read marks. Also called when the page is hidden or left. */
	async flush() {
		clearTimeout(this.#flushTimer);
		this.#flushTimer = undefined;
		const ids = [...this.#pendingRead];
		if (!ids.length) return;
		this.#pendingRead.clear();
		try {
			for (let i = 0; i < ids.length; i += 500) await api.markRead(ids.slice(i, i + 500));
		} catch {
			for (const id of ids) this.#pendingRead.add(id);
			this.error = 'Couldn’t save what you read. It will be tried again.';
			this.#flushTimer = setTimeout(() => this.flush(), READ_FLUSH_MS * 4);
		}
	}

	/** Sends the read marks with the page's last breath (tab closed or hidden). */
	flushOnExit() {
		const ids = [...this.#pendingRead];
		if (!ids.length) return;
		this.#pendingRead.clear();
		clearTimeout(this.#flushTimer);
		this.#flushTimer = undefined;
		for (let i = 0; i < ids.length; i += 500) {
			// keepalive: the request outlives the tab. Nobody is left to hear a failure.
			api.markRead(ids.slice(i, i + 500), true, { keepalive: true }).catch(() => {});
		}
	}

	async toggleRead(itemId: string) {
		const item = this.#find(itemId);
		if (!item) return;
		const read = !item.readAt;
		this.#setRead(item, read);
		this.#pendingRead.delete(itemId);
		await this.#patch(itemId, { read }, () => this.#setRead(item, !read));
	}

	async toggleStar(itemId: string) {
		const item = this.#find(itemId);
		if (!item) return;
		// In the Starred view, an unstarred item stays until the next load, so a slip is undone
		// with one more press.
		const before = item.starredAt;
		const starred = !before;
		item.starredAt = starred ? nowIso() : null;
		this.starredCount = Math.max(0, this.starredCount + (starred ? 1 : -1));
		await this.#patch(itemId, { starred }, () => {
			item.starredAt = before;
			this.starredCount = Math.max(0, this.starredCount + (starred ? -1 : 1));
		});
	}

	/**
	 * More (1) or less (-1) of this (SI-544). Pressing the vote the item already has takes it
	 * back. Returns the item's vote afterwards.
	 */
	async vote(itemId: string, vote: 1 | -1): Promise<number> {
		const item = this.#find(itemId);
		if (!item) return 0;
		const before = { vote: item.vote, voteReason: item.voteReason };
		const next = item.vote === vote ? 0 : vote;
		item.vote = next;
		item.voteReason = null;
		this.askingWhy = next === -1 ? itemId : null;
		await this.#patch(itemId, { vote: next }, () => {
			Object.assign(item, before);
			this.askingWhy = null;
		});
		return item.vote;
	}

	/**
	 * Why less of this, after a downvote (SI-544), and the end of the question. Null takes the
	 * reason back; Skip sends it to close the question without one.
	 */
	async setVoteReason(itemId: string, voteReason: VoteReason | null) {
		const item = this.#find(itemId);
		if (this.askingWhy === itemId) this.askingWhy = null;
		if (!item || item.vote !== -1 || item.voteReason === voteReason) return;
		const before = item.voteReason;
		item.voteReason = voteReason;
		await this.#patch(itemId, { voteReason }, () => (item.voteReason = before));
	}

	/**
	 * Toggles one of your labels on the item (SI-545): Signal, Facts or Hype, more than one
	 * allowed. Kept in a fixed order, as the server stores them.
	 */
	async toggleLabel(itemId: string, label: ItemLabel) {
		const item = this.#find(itemId);
		if (!item) return;
		const before = { labels: item.labels, labeledAt: item.labeledAt };
		const labels = toggledLabels(item.labels, label);
		item.labels = labels;
		item.labeledAt = labels.length ? nowIso() : null;
		await this.#patch(itemId, { labels }, () => Object.assign(item, before));
	}

	/**
	 * Splits the item from its story, or puts it back (SI-540). The stream then loads again: the
	 * story's card and the item's own change.
	 */
	async splitStory(itemId: string) {
		const item = this.#find(itemId);
		if (!item) return;
		const storySplit = !item.storySplit;
		let saved = true;
		await this.#patch(itemId, { storySplit }, () => (saved = false));
		if (saved) await this.reload();
	}

	async #patch(itemId: string, patch: ItemPatchRequest, undo: () => void) {
		try {
			await api.updateItem(itemId, patch);
			this.error = null;
		} catch {
			undo();
			this.error = 'Couldn’t save that change. Try again.';
		}
	}

	/**
	 * Everything up to the newest loaded item, and older items not paged in yet; with a tag, a
	 * keyword or score bounds, only the items the stream shows. Sorted by a score, the first item isn't the
	 * newest: then every unread item that had arrived. Items that arrived after the page loaded
	 * stay unread, also when their feed dates them older. Returns whether the server took it.
	 */
	async markAllRead(): Promise<boolean> {
		const first = this.items[0];
		if (!first) return false;
		const upTo = this.sort === 'newest' ? cursorOf(first) : null;
		const before = this.items.map((item) => item.readAt);
		const unreadBefore = this.unreadCount;
		const now = nowIso();
		for (const item of this.items) item.readAt ??= now;
		try {
			const { updated } = await api.markAllRead(upTo, this.loadedAt, {
				tag: this.tag?.id,
				keyword: this.keyword?.id,
				topic: this.topic?.id,
				...this.scores
			});
			this.unreadCount = Math.max(0, unreadBefore - updated);
			this.#pendingRead.clear();
			this.error = null;
			return true;
		} catch {
			this.items.forEach((item, i) => (item.readAt = before[i] ?? null));
			this.error = 'Couldn’t mark everything as read. Try again.';
			return false;
		}
	}
}
