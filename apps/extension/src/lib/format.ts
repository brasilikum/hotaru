/** How a feed is described in the popup: enough to spot a dead one. */
import type { Feed } from './messages.ts';

/** A feed without a post for this long is called quiet. */
export const QUIET_DAYS = 180;

const FORMATS: Record<Feed['format'], string> = {
	rss: 'RSS',
	atom: 'Atom',
	rdf: 'RDF',
	json: 'JSON Feed',
	github: 'GitHub releases',
	api: 'JSON API'
};

export interface FeedFacts {
	/** "RSS · 24 items" */
	summary: string;
	/** "Last post 3 Nov 2026", or "No posts yet". */
	last: string;
	/** No post for QUIET_DAYS, or none at all. */
	quiet: boolean;
}

export function feedFacts(feed: Feed, now = new Date(), locale?: string): FeedFacts {
	const kind = feed.type === 'youtube' ? 'YouTube' : FORMATS[feed.format];
	const items = `${feed.itemCount} ${feed.itemCount === 1 ? 'item' : 'items'}`;
	const summary = `${kind} · ${items}`;
	if (!feed.newestItemAt) return { summary, last: 'No posts yet', quiet: true };
	const newest = new Date(feed.newestItemAt);
	const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(newest);
	const quiet = now.getTime() - newest.getTime() > QUIET_DAYS * 86_400_000;
	return { summary, last: `Last post ${date}`, quiet };
}

/** The name to show: the feed's title, else its address without the scheme. */
export function feedName(feed: Feed): string {
	return feed.title?.trim() || feed.url.replace(/^https?:\/\//, '');
}
