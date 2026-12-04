// Adding a source by its address (SI-524): find the feed, follow it, fetch it once.
import { and, eq, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { items, sources, subscriptions, type SourceType } from '../db/schema.ts';
import {
	discoverFeeds,
	DiscoveryError,
	normalizeInputUrl,
	type DiscoveredFeed,
	type DiscoverOptions
} from '../feeds/discover.ts';
import { githubRepoOf, githubSourceUrl } from '../feeds/github.ts';
import { FeedFetchError } from '../feeds/http.ts';
import { apiSourceUrl, fetchJsonApi, normalizeApiMapping } from '../feeds/json-api.ts';
import type { RefreshOptions, RefreshResult } from '../feeds/refresh.ts';
import {
	fetchWebPage,
	normalizeRecipe,
	previousUrlsFor,
	webSourceUrl,
	type ReadPage,
	type WebRecipe
} from '../feeds/web-page.ts';
import { IMMEDIATE } from '../db/client.ts';
import { refreshOnce } from '../scheduler/scheduler.ts';
import {
	findSource,
	getSubscription,
	moveSubscription,
	sourceTypeOf,
	subscribe,
	unsubscribe,
	type SubscriptionView
} from './sources.ts';

export interface DiscoveredFeedView extends DiscoveredFeed {
	/** The user's subscription to this feed, if they follow it already. */
	subscriptionId: string | null;
}

/** The feeds at an address (feeds/discover.ts), each marked when the user already follows it. */
export async function discoverForUser(
	db: Db,
	userId: string,
	input: string,
	options: DiscoverOptions = {}
): Promise<DiscoveredFeedView[]> {
	const feeds = await discoverFeeds(input, options);
	return feeds.map((feed) => ({
		...feed,
		subscriptionId: subscriptionIdFor(db, userId, feed.url, feed.type)
	}));
}

function subscriptionIdFor(
	db: Db,
	userId: string,
	url: string,
	type: SourceType = sourceTypeOf(url)
): string | null {
	const source = findSource(db, type, url);
	if (!source) return null;
	return (
		db
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.where(and(eq(subscriptions.userId, userId), eq(subscriptions.sourceId, source.id)))
			.get()?.id ?? null
	);
}

export interface FollowInput {
	/**
	 * The feed's address, usually one discoverForUser() returned. A GitHub repository's page
	 * follows its releases; with `type: 'github'`, `owner/repo` does too. With `mapping`, the
	 * address of a JSON API.
	 */
	url: string;
	/** `github`: the address is a repository, also as `owner/repo`. Missing: from the address. */
	type?: 'github';
	/** Where a JSON API's items and their fields are (feeds/json-api.ts). Makes it an `api` source. */
	mapping?: ApiMappingInput;
	/** How to read a web page without a feed (feeds/web-page.ts). Makes it a `web` source. */
	recipe?: WebRecipeInput;
	/** The user's name for it. Empty: the feed's own title. */
	title?: string;
	tags?: string[];
}

export type ApiMappingInput = Parameters<typeof normalizeApiMapping>[0];
export type WebRecipeInput = Parameters<typeof normalizeRecipe>[0];

/**
 * The source a follow means: its type, URL and config. Throws DiscoveryError for an address
 * or mapping that won't do.
 */
export function resolveSource(input: Pick<FollowInput, 'url' | 'type' | 'mapping' | 'recipe'>): {
	type: SourceType;
	url: string;
	config?: Record<string, unknown>;
} {
	if (input.recipe) {
		// One source per page and recipe (SI-572): the same recipe is fetched once, and changing
		// it never changes anyone else's.
		const recipe = normalizeRecipe(input.recipe);
		return {
			type: 'web',
			url: webSourceUrl(normalizeInputUrl(input.url), recipe),
			config: { recipe }
		};
	}
	if (input.mapping) {
		const mapping = normalizeApiMapping(input.mapping);
		return {
			type: 'api',
			url: apiSourceUrl(normalizeInputUrl(input.url), mapping),
			config: { mapping }
		};
	}
	if (input.type === 'github') {
		const repo = githubRepoOf(input.url, { shorthand: true });
		if (!repo) throw new DiscoveryError('Enter a GitHub repository, such as sveltejs/kit.');
		return { type: 'github', url: githubSourceUrl(repo) };
	}
	const url = normalizeInputUrl(input.url);
	return { type: sourceTypeOf(url), url };
}

export interface FollowResult {
	subscription: SubscriptionView;
	/** False when the user already followed the feed; nothing changed then. */
	created: boolean;
	/** The first fetch. Missing when the source was fetched before (others follow it). */
	refresh?: RefreshResult;
}

/**
 * Follows the feed at a URL. A source nobody follows yet is fetched right away, and if that
 * fetch fails, nothing is kept: the subscription and the new source are removed again and
 * the FeedFetchError is thrown, so a typo never leaves a dead source behind. A source others
 * already follow is shared: no fetch, and the latest items arrive through the backfill.
 * Throws DiscoveryError for an address that isn't http(s).
 */
export async function followFeed(
	db: Db,
	userId: string,
	input: FollowInput,
	options: RefreshOptions = {}
): Promise<FollowResult> {
	const { type, url, config } = resolveSource(input);
	const existing = findSource(db, type, url);
	const alreadyFollowed = existing && subscriptionIdFor(db, userId, url, type);
	if (alreadyFollowed) {
		return { subscription: getSubscription(db, userId, alreadyFollowed)!, created: false };
	}

	const { source, subscription } = subscribe(db, userId, {
		type,
		url,
		config,
		title: input.title?.trim() || undefined,
		tags: input.tags
	});

	// Someone else follows it and it fetches fine: the backfill gave the user its items. A source
	// whose fetches fail (a dead URL another user imported) is checked like a new one.
	if (source.lastFetchedAt && source.consecutiveFailures === 0) {
		return { subscription: getSubscription(db, userId, subscription.id)!, created: true };
	}

	const refresh = await refreshOnce(db, source.id, options);
	if (refresh.outcome === 'failed') {
		forget(db, userId, subscription.id, source.id);
		const { kind, message, httpStatus } = refresh.error!;
		throw new FeedFetchError(kind, message, { httpStatus });
	}
	return { subscription: getSubscription(db, userId, subscription.id)!, created: true, refresh };
}

/**
 * Undoes a follow whose first fetch failed. The source goes too when nobody follows it and it
 * has no items: then nothing is lost, starred items of former subscribers included.
 */
function forget(db: Db, userId: string, subscriptionId: string, sourceId: string) {
	unsubscribe(db, userId, subscriptionId);
	db.delete(sources)
		.where(
			and(
				eq(sources.id, sourceId),
				sql`not exists (select 1 from ${subscriptions} where ${subscriptions.sourceId} = ${sources.id})`,
				sql`not exists (select 1 from ${items} where ${items.sourceId} = ${sources.id})`
			)
		)
		.run();
}

export interface ApiPreview {
	/** The source URL a follow with this mapping makes. */
	url: string;
	/** Entries the mapping found in the API's answer. */
	itemCount: number;
	/** The first few items as they would arrive. */
	items: Array<{ title: string; url: string | null; publishedAt: Date; excerpt: string | null }>;
	/** The user's subscription, if they follow this API with this mapping already. */
	subscriptionId: string | null;
}

/** Items in a preview: enough to see whether the mapping is right. */
export const PREVIEW_ITEMS = 5;

/**
 * Fetches a JSON API and maps its answer, to see what following it would bring. Writes
 * nothing. Throws DiscoveryError for a bad address or mapping, FeedFetchError when the API
 * fails, isn't JSON, or the items path finds nothing (`mapping`).
 */
export async function previewApi(
	db: Db,
	userId: string,
	input: { url: string; mapping: ApiMappingInput },
	options: DiscoverOptions = {}
): Promise<ApiPreview> {
	const { url, config } = resolveSource(input);
	const result = await fetchJsonApi({ url, config: config! }, options);
	const found = result.status === 'ok' ? result.feed.items : [];
	return {
		url,
		itemCount: found.length,
		items: found.slice(0, PREVIEW_ITEMS).map((item) => ({
			title: item.title,
			url: item.url ?? null,
			publishedAt: item.publishedAt,
			excerpt: item.excerpt ?? null
		})),
		subscriptionId: subscriptionIdFor(db, userId, url, 'api')
	};
}

export interface WebPagePreview {
	/** The source URL a follow with this recipe makes. */
	url: string;
	/** The page's title, the source's name. */
	title: string | null;
	/** Posts the recipe found. A watched page: 0. */
	itemCount: number;
	/** The first few posts as they would arrive. */
	items: ApiPreview['items'];
	/** A watched page: the beginning of the text that is watched. */
	text: string | null;
	/** The user's subscription, if they follow this page already. */
	subscriptionId: string | null;
}

/** Characters of a watched page's text in a preview. */
const PREVIEW_TEXT = 1500;

/**
 * Fetches a web page and reads it with a recipe, to see what following it would bring. Writes
 * nothing. Throws DiscoveryError for a bad address or recipe, FeedFetchError when the page
 * fails or the recipe finds nothing (`mapping`).
 */
export async function previewWebPage(
	db: Db,
	userId: string,
	input: { url: string; recipe: WebRecipeInput },
	options: DiscoverOptions = {}
): Promise<WebPagePreview> {
	const { url, config } = resolveSource(input);
	const result = await fetchWebPage({ url, config: config! }, options);
	if (result.status !== 'ok') throw new FeedFetchError('http', 'The page sent nothing.');
	return webPagePreview(db, userId, url, {
		title: result.feed.title,
		items: result.feed.items,
		snapshot: result.state?.snapshot as ReadPage['snapshot']
	});
}

/** A page read with a recipe (readWebPage()), as a preview. */
export function webPagePreview(
	db: Db,
	userId: string,
	url: string,
	page: Pick<ReadPage, 'title' | 'items' | 'snapshot'>
): WebPagePreview {
	return {
		url,
		title: page.title ?? null,
		itemCount: page.items.length,
		items: page.items.slice(0, PREVIEW_ITEMS).map((item) => ({
			title: item.title,
			url: item.url ?? null,
			publishedAt: item.publishedAt,
			excerpt: item.excerpt ?? null
		})),
		text: page.snapshot ? page.snapshot.text.slice(0, PREVIEW_TEXT) : null,
		subscriptionId: subscriptionIdFor(db, userId, url, 'web')
	};
}

/**
 * Gives a web page the user follows a new recipe (made again after the page's layout changed,
 * or fixed by hand). A recipe is part of the source's identity (SI-572), so the change is the
 * user's alone:
 *
 * - Nobody else follows the source, and no source has the new recipe yet: the source takes the
 *   new recipe and its URL, and keeps its items, history and schedule.
 * - Others follow it, or a source with the new recipe exists: the subscription moves to the
 *   source with the new recipe, made if missing (moveSubscription()). The others keep theirs.
 *
 * A watched page starts over: the next fetch takes its text as it is, without a change item.
 * Returns the recipe and the source that now has it, or undefined if the subscription isn't
 * the user's or not a web page. Throws DiscoveryError for a recipe that won't do, or when the
 * user follows the page with that recipe already (another subscription).
 */
export function setRecipe(
	db: Db,
	userId: string,
	subscriptionId: string,
	input: WebRecipeInput
): { recipe: WebRecipe; sourceId: string } | undefined {
	const recipe = normalizeRecipe(input);
	return db.transaction((tx) => {
		const row = tx
			.select({
				sourceId: sources.id,
				type: sources.type,
				url: sources.url,
				title: sources.title,
				siteUrl: sources.siteUrl,
				config: sources.config
			})
			.from(subscriptions)
			.innerJoin(sources, eq(sources.id, subscriptions.sourceId))
			.where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.userId, userId)))
			.get();
		if (!row || row.type !== 'web') return undefined;
		const url = webSourceUrl(row.url, recipe);
		// No validators either way: the next fetch reads the page in full with the recipe.
		const fresh = { etag: null, lastModified: null };
		if (url === row.url) {
			tx.update(sources).set(fresh).where(eq(sources.id, row.sourceId)).run();
			return { recipe, sourceId: row.sourceId };
		}

		const target = findSource(tx, 'web', url);
		const shared = tx
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.where(and(eq(subscriptions.sourceId, row.sourceId), ne(subscriptions.userId, userId)))
			.get();
		if (!target && !shared) {
			const { snapshot, recipeBroken, previousUrls, ...config } = row.config;
			void snapshot;
			void recipeBroken;
			void previousUrls;
			// Earlier addresses go along, with the new recipe's fragment: the old recipe's would
			// lead a follow with that recipe here.
			const moved = previousUrlsFor(row.config, recipe, url);
			tx.update(sources)
				.set({
					...fresh,
					url,
					config: { ...config, recipe, ...(moved ? { previousUrls: moved } : {}) }
				})
				.where(eq(sources.id, row.sourceId))
				.run();
			return { recipe, sourceId: row.sourceId };
		}

		if (target) {
			const followed = tx
				.select({ id: subscriptions.id })
				.from(subscriptions)
				.where(and(eq(subscriptions.sourceId, target.id), eq(subscriptions.userId, userId)))
				.get();
			if (followed) throw new DiscoveryError('You follow this page with that recipe already.');
		}
		let to = target;
		if (!to) {
			// The page's own title until the first fetch names it.
			tx.insert(sources)
				.values({ type: 'web', url, config: { recipe }, title: row.title, siteUrl: row.siteUrl })
				.run();
			to = findSource(tx, 'web', url)!;
		}
		moveSubscription(tx, userId, subscriptionId, row.sourceId, to);
		return { recipe, sourceId: to.id };
	}, IMMEDIATE);
}
