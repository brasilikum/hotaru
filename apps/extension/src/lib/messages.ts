/**
 * What the popup, the options page and the badge script ask the background for. Only the
 * background calls the API: with the host permission, its requests aren't subject to CORS.
 * Answers are plain objects, because an Error doesn't survive runtime messaging.
 */
import type { DiscoverResponse, MeResponse, SubscribeResponse } from '@hotaru/sdk';
import { browser } from 'wxt/browser';
import type { RawLink } from './feed-links.ts';

export type Feed = DiscoverResponse['feeds'][number];

export type Request =
	/** Calls /api/v1/me with these values, saved or not. */
	| { type: 'test'; url: string; token: string }
	/** The feeds at an address; `links` are the page's own feed links, for a second try. */
	| { type: 'discover'; url: string; links: string[] }
	| { type: 'subscribe'; url: string; title: string; tags: string[] }
	/** Your tag names, for suggestions. */
	| { type: 'tags' }
	/** Registers or removes the badge script to match the settings. */
	| { type: 'syncBadge' }
	/**
	 * A page's links, for the count on the icon: from the badge script (its own tab), or from
	 * the popup, which names the tab.
	 */
	| { type: 'pageLinks'; links: RawLink[]; tabId?: number };

export interface Answers {
	test: MeResponse;
	discover: { feeds: Feed[]; instance: string };
	subscribe: SubscribeResponse & { instance: string };
	tags: string[];
	syncBadge: { registered: boolean };
	pageLinks: { count: number };
}

export type Result<T> = { ok: true; value: T } | { ok: false; message: string; status?: number };

export type Answer<R extends Request> = Result<Answers[R['type']]>;

/** Sends a request to the background. A failed send is a failed answer, never a throw. */
export async function ask<R extends Request>(request: R): Promise<Answer<R>> {
	try {
		const answer = (await browser.runtime.sendMessage(request)) as Answer<R> | undefined;
		return (
			answer ?? { ok: false, message: 'The extension didn’t answer. Reload it and try again.' }
		);
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) };
	}
}
