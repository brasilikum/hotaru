import type { Subscription } from '@hotaru/sdk';

/** Where a source's items come from, for people (SI-538). */
export const SOURCE_TYPE_LABELS: Record<Subscription['type'], string> = {
	rss: 'RSS feed',
	youtube: 'YouTube channel',
	web: 'Web page',
	github: 'GitHub releases',
	api: 'JSON API',
	link: 'Links you added'
};

/** What the address a source fetches is called in its editor. */
export const ADDRESS_LABELS: Partial<Record<Subscription['type'], string>> = {
	github: 'Repository',
	api: 'API',
	web: 'Page'
};

/**
 * The address a source fetches, for people: a JSON API's without the fragment that stands for
 * its mapping, a web page's without the one for its recipe (SI-572), none for added links (they
 * are never fetched).
 */
export function fetchedAddress(s: Pick<Subscription, 'type' | 'url'>): string | null {
	if (s.type === 'link') return null;
	if (s.type === 'api') return s.url.replace(/#hotaru-mapping=[\da-f]+$/, '');
	if (s.type === 'web') return s.url.replace(/#hotaru-recipe=[\da-f]+$/, '');
	return s.url;
}
