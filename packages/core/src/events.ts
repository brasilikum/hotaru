import { EventEmitter } from 'node:events';

/** New items reached a user's stream. */
export interface ItemsArrived {
	userId: string;
	count: number;
	/** The new items. Push notifications use them when no pipeline runs (SI-583). */
	itemIds?: string[];
}

/**
 * A user's items left the AI pipeline (SI-583): stored, judged by the gate and scored, or
 * failed. Push notifications wait for this, so a minimum Signal can apply.
 */
export interface ItemsReady {
	userId: string;
	itemIds: string[];
}

interface StreamEventMap {
	items: [ItemsArrived];
	ready: [ItemsReady];
}

// On globalThis, like the runtime: Vite's hot reload must not split listeners and emitters
// across two copies of this module.
const key = Symbol.for('hotaru.streamEvents');
const store = globalThis as typeof globalThis & { [key]?: EventEmitter<StreamEventMap> };

/**
 * In-process events for live updates (SI-528). The fetcher emits `items` after storing new
 * items; the web server's /api/v1/events endpoint forwards them to the user's open pages.
 * One process runs the fetcher and the web server (ADR-0001), so no broker is needed.
 */
export const streamEvents: EventEmitter<StreamEventMap> = (store[key] ??= (() => {
	const emitter = new EventEmitter<StreamEventMap>();
	// One listener per open page; there is no meaningful upper bound to warn about.
	emitter.setMaxListeners(0);
	return emitter;
})());
