import { DiscoveryError, FeedFetchError } from '@hotaru/core';

/**
 * What to tell the user when finding or following a feed failed, or undefined for an error
 * that isn't about the address (a bug: let it surface as a 500). Says what kind of failure it
 * was, never the resolved address or the network error chain: those would let a user probe
 * which internal names resolve, and to what.
 */
export function explainSourceError(e: unknown): string | undefined {
	if (e instanceof DiscoveryError) return e.message;
	if (!(e instanceof FeedFetchError)) return undefined;
	switch (e.kind) {
		case 'blocked':
			return 'That address points to a private network, which Hotaru doesn’t fetch.';
		case 'not_feed':
			return 'That address is a web page, not a feed. Search for its feeds instead.';
		case 'not_page':
			return 'That address isn’t a web page. If it’s a feed, follow it under Feed or site.';
		case 'parse':
			return 'The feed, or the API’s answer, is too broken to read.';
		case 'mapping':
			// About the user's own field mapping or recipe, never an address (json-api.ts, web-page.ts).
			return e.message;
		case 'too_large':
			return 'The feed is too large to read.';
		case 'http':
			return e.httpStatus
				? `The site answered with HTTP ${e.httpStatus}.`
				: 'The address couldn’t be fetched (too many redirects, or not http or https).';
		case 'timeout':
			return 'The site didn’t answer in time.';
		case 'dns':
			return 'That site’s name doesn’t resolve.';
		case 'tls':
			return 'The site’s secure connection failed (TLS).';
		default:
			return 'The site couldn’t be reached.';
	}
}
