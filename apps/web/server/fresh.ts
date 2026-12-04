// Files that must never be served stale, by the browser or a CDN in front of the server. The
// service worker is the one that shows push notifications: a CDN that kept an old copy (one from
// before the push handler) left every push delivered and dropped (SI-583). version.json is what
// open pages ask to notice a deploy (SI-581). adapter-node gives only /_app/immutable/ a
// Cache-Control header, and a CDN applies its own default to the rest (Cloudflare: 4 hours).
import type { IncomingMessage, ServerResponse } from 'node:http';

export const NEVER_STALE = ['/service-worker.js', '/_app/version.json'] as const;

export const NO_CACHE = 'no-cache, no-store, must-revalidate';

/** Marks the response not to be cached when it's one of those files. Before the app answers. */
export function neverStale(
	req: Pick<IncomingMessage, 'url'>,
	res: Pick<ServerResponse, 'setHeader'>
) {
	const path = (req.url ?? '').split('?')[0];
	if ((NEVER_STALE as readonly string[]).includes(path ?? '')) {
		res.setHeader('cache-control', NO_CACHE);
		// Cloudflare and other CDNs read this one too, and it can't be overridden by a browser TTL.
		res.setHeader('cdn-cache-control', 'no-store');
	}
}
