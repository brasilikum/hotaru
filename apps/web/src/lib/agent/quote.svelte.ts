/**
 * Items the reader sends to the agent chat (SI-550): "Send to chat" on a card, a search result or
 * the reader, or the `c` shortcut. They wait as chips above the chat's message field and go out
 * with the next message, as item IDs the server looks up. The layout opens the panel when one
 * comes in. docs/chat.md
 */

/** The same as MAX_QUOTED_ITEMS in @hotaru/core's chat.ts. */
export const MAX_QUOTES = 5;

export interface Quote {
	itemId: string;
	title: string;
	source: string;
}

class Quotes {
	items = $state<Quote[]>([]);
	/** Counts up with every item sent: the layout opens the panel, the panel focuses its field. */
	requests = $state(0);

	/** Adds an item (once), dropping the oldest beyond the limit. */
	add(quote: Quote) {
		if (!this.items.some((q) => q.itemId === quote.itemId))
			this.items = [...this.items, quote].slice(-MAX_QUOTES);
		this.requests++;
	}

	remove(itemId: string) {
		this.items = this.items.filter((q) => q.itemId !== itemId);
	}

	clear() {
		this.items = [];
	}
}

export const quotes = new Quotes();

/** Sends an item of the stream to the chat. */
export function sendToChat(item: { itemId: string; title: string; sourceTitle: string }) {
	quotes.add({ itemId: item.itemId, title: item.title, source: item.sourceTitle });
}
