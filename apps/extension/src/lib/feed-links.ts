/**
 * The feeds a page announces in <link rel="alternate">. Read without a network call, for the
 * count on the toolbar icon and as a second try when the server finds nothing at the page's
 * address (a page behind a login, say). The popup's list always comes from the server.
 */

/** A <link> as the page has it. `href` is the resolved address (the element's .href). */
export interface RawLink {
	rel: string;
	type: string;
	href: string;
}

const FEED_TYPES = new Set([
	'application/rss+xml',
	'application/atom+xml',
	'application/rdf+xml',
	'application/feed+json',
	'application/json'
]);

/** At most this many links are sent to the server for a second try. */
export const MAX_LINKS = 10;

/** The http(s) feed addresses among a page's links, each once, in page order. */
export function feedLinks(links: readonly RawLink[]): string[] {
	const found = new Set<string>();
	for (const link of links) {
		const rels = link.rel.toLowerCase().split(/\s+/);
		const type = link.type.toLowerCase().split(';')[0]!.trim();
		if (!rels.includes('alternate') || !FEED_TYPES.has(type)) continue;
		// A JSON alternate is a feed only by convention; skip the oEmbed and API ones.
		if (type === 'application/json' && /oembed|wp-json/i.test(link.href)) continue;
		if (!/^https?:\/\//i.test(link.href)) continue;
		found.add(link.href);
	}
	return [...found];
}

/**
 * Reads the page's <link rel="alternate"> elements. Runs inside the page (scripting.executeScript
 * and the badge script), so it uses nothing from outside its own body.
 */
export function readPageLinks(): RawLink[] {
	return Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel][href]'), (link) => ({
		rel: link.rel,
		type: link.type,
		href: link.href
	}));
}
