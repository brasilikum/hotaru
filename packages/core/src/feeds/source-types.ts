// The source type plug-in interface (SI-557): what each kind of source does differently when
// it is fetched. Everything else (scheduling, health, storing items, the pipeline) is shared.
// Adding a type: docs/source-types.md
import type { Dispatcher } from 'undici';
import type { Db } from '../db/client.ts';
import type { SourceType, sources } from '../db/schema.ts';
import { addFullArticles, wantsFullArticles } from '../services/full-article.ts';
import type { NewItem } from '../services/items.ts';
import { fetchGithubReleases, isGithubSourceUrl, retireOlderReleases } from './github.ts';
import type { GithubOptions } from './github.ts';
import { FeedFetchError } from './http.ts';
import { fetchJsonApi } from './json-api.ts';
import { addPageImages } from './page-image.ts';
import { fetchWebPage, flagRecipe, isPageChange } from './web-page.ts';
import type { HostPool } from './pool.ts';
import { fetchFeed, type FeedResult, type FetchFeedOptions } from './refresh.ts';
import { prepareVideos, type YoutubeOptions } from './youtube.ts';

export type SourceRow = typeof sources.$inferSelect;

/** What a fetch gets besides the source: the pool, timeouts, the clock, per-type options. */
export interface SourceFetchContext extends Omit<FetchFeedOptions, 'etag' | 'lastModified'> {
	github?: GithubOptions;
}

/** What preparing new items gets: where they go, and how to look things up politely. */
export interface PrepareContext {
	db: Db;
	sourceId: string;
	pool: HostPool;
	dispatcher?: Dispatcher;
	now: () => Date;
	youtube?: YoutubeOptions;
	/** Look up the share image of new items' pages. Default true. */
	pageImages?: boolean;
}

/**
 * One kind of source. `fetch` is all a type must have; the rest is optional.
 *
 * refreshSource() calls, in this order: `fetch`, then keeps the newest `maxItemsPerFetch`
 * items, drops those already stored, calls `prepare` with the new ones, stores them for every
 * subscriber, and calls `afterStore`. Failures are FeedFetchErrors thrown by `fetch`; the
 * scheduler backs off and the source's health shows them.
 */
export interface SourceTypeHandler {
	readonly type: SourceType;
	/** Where the items come from, for people: "RSS feed", "GitHub releases". */
	readonly label: string;
	/** False: the scheduler never fetches it (items are added by hand). Default true. */
	readonly polled?: boolean;
	/** Items stored per fetch, newest first. Default MAX_ITEMS_PER_FETCH. */
	readonly maxItemsPerFetch?: number;
	/** Items a new subscriber of a source others follow gets. Default BACKFILL_ITEMS. */
	readonly backfillItems?: number;
	/**
	 * Whether a URL someone follows is this type's without asking: YouTube's channel feeds,
	 * GitHub repository pages. Types that need more than a URL (a JSON API's mapping) leave
	 * it out and are asked for by name.
	 */
	claims?(url: string): boolean;
	/** Fetches the source. Writes nothing. Throws FeedFetchError. */
	fetch(source: SourceRow, context: SourceFetchContext): Promise<FeedResult>;
	/** Looks up what the fetch leaves out, for new items only. Never throws for a failed lookup. */
	prepare?(items: NewItem[], context: PrepareContext): Promise<NewItem[]>;
	/**
	 * False: items may share a link, such as the changes of one watched page, so they are told
	 * apart by guid only. Default true: a link the source has under another guid is dropped.
	 */
	readonly urlsIdentifyItems?: boolean;
	/** After a fetch that worked and its new items are stored. */
	afterStore?(db: Db, sourceId: string, result: { newItems: number }): void;
	/** After a fetch that failed, once the failure is recorded. */
	afterFailure?(db: Db, sourceId: string, error: FeedFetchError): void;
}

const feedFetch: SourceTypeHandler['fetch'] = (source, context) =>
	fetchFeed(source.url, {
		...context,
		etag: source.etag ?? undefined,
		lastModified: source.lastModified ?? undefined
	});

/**
 * Articles and images for items with a link: the full article when a subscriber asked for it
 * (SI-568), which also gives the share image, then the page's share image for the rest (SI-527).
 */
async function prepareArticles(items: NewItem[], context: PrepareContext): Promise<NewItem[]> {
	const lookup = { pool: context.pool, dispatcher: context.dispatcher, now: context.now };
	let prepared = wantsFullArticles(context.db, context.sourceId)
		? await addFullArticles(items, lookup)
		: items;
	if (context.pageImages !== false) prepared = await addPageImages(prepared, lookup);
	return prepared;
}

const rss: SourceTypeHandler = {
	type: 'rss',
	label: 'RSS feed',
	fetch: feedFetch,
	prepare: prepareArticles
};

const youtube: SourceTypeHandler = {
	type: 'youtube',
	label: 'YouTube channel',
	claims(url) {
		try {
			const { hostname, pathname } = new URL(url);
			return /(^|\.)youtube\.com$/.test(hostname) && pathname === '/feeds/videos.xml';
		} catch {
			return false;
		}
	},
	fetch: feedFetch,
	// Duration, live and the large thumbnail, which the feed leaves out (SI-526).
	prepare: (items, context) =>
		prepareVideos(items, {
			pool: context.pool,
			dispatcher: context.dispatcher,
			now: context.now,
			...context.youtube
		})
};

const github: SourceTypeHandler = {
	type: 'github',
	label: 'GitHub releases',
	// Only the latest release keeps a card, so only the latest is worth storing.
	maxItemsPerFetch: 1,
	backfillItems: 1,
	claims: isGithubSourceUrl,
	fetch: (source, context) => fetchGithubReleases(source, context),
	prepare: (items, context) =>
		context.pageImages === false
			? Promise.resolve(items)
			: addPageImages(items, {
					pool: context.pool,
					dispatcher: context.dispatcher,
					now: context.now
				}),
	afterStore(db, sourceId, { newItems }) {
		if (newItems) retireOlderReleases(db, sourceId);
	}
};

const api: SourceTypeHandler = {
	type: 'api',
	label: 'JSON API',
	fetch: (source, context) => fetchJsonApi(source, context),
	prepare: prepareArticles
};

const web: SourceTypeHandler = {
	type: 'web',
	label: 'Web page',
	// A page lists its latest posts; older ones aren't worth a flood of undated items.
	maxItemsPerFetch: 50,
	// A watched page's changes all link to the page.
	urlsIdentifyItems: false,
	fetch: (source, context) => fetchWebPage(source, context),
	// A watched page's change keeps its diff: no full article for it, only the share image.
	prepare: async (items, context) => {
		const changes = items.filter(isPageChange);
		const posts = items.filter((item) => !isPageChange(item));
		const prepared = posts.length ? await prepareArticles(posts, context) : [];
		const images =
			changes.length && context.pageImages !== false
				? await addPageImages(changes, {
						pool: context.pool,
						dispatcher: context.dispatcher,
						now: context.now
					})
				: changes;
		return [...prepared, ...images];
	},
	afterStore: (db, sourceId) => flagRecipe(db, sourceId, null),
	afterFailure(db, sourceId, error) {
		// The recipe finds nothing: the page's layout changed, and the recipe needs remaking.
		if (error.kind === 'mapping') flagRecipe(db, sourceId, error.message);
	}
};

const link: SourceTypeHandler = {
	type: 'link',
	label: 'Added links',
	// Links come in one at a time (services/links.ts); there is nothing to fetch.
	polled: false,
	fetch: async (source) => ({ status: 'not_modified', finalUrl: source.url })
};

/** Every source type Hotaru can fetch. */
export const sourceTypes: Partial<Record<SourceType, SourceTypeHandler>> = {
	rss,
	youtube,
	github,
	api,
	web,
	link
};

/** The handler of a type. Throws FeedFetchError `not_feed` for a type without one. */
export function sourceTypeHandler(type: SourceType): SourceTypeHandler {
	const handler = sourceTypes[type];
	if (!handler) throw new FeedFetchError('not_feed', `Hotaru can’t fetch ${type} sources yet`);
	return handler;
}

/** The types the scheduler fetches. */
export function polledSourceTypes(): SourceType[] {
	return Object.values(sourceTypes)
		.filter((handler) => handler.polled !== false)
		.map((handler) => handler.type);
}

/** The type a followed URL is: the first type that claims it, else an RSS feed. */
export function sourceTypeOfUrl(url: string): SourceType {
	for (const handler of Object.values(sourceTypes)) if (handler.claims?.(url)) return handler.type;
	return 'rss';
}
