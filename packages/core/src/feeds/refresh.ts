// Fetching a source and storing what it returns: new items, validators, health.
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Dispatcher } from 'undici';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { items, sources } from '../db/schema.ts';
import { applySchedule, type ApplyScheduleInput } from '../scheduler/schedule.ts';
import { fetchedGuid, notCarried } from '../services/carried.ts';
import { addItems, type NewItem } from '../services/items.ts';
import {
	FeedFetchError,
	fetchDocument,
	type FetchDocumentOptions,
	type FetchedDocument,
	type FetchErrorKind,
	type Validators
} from './http.ts';
import { parseFeedDocument, type ParsedFeed } from './parse.ts';
import { HostPool, poolLimitsFromEnv } from './pool.ts';
import type { GithubOptions } from './github.ts';
import { sourceTypeHandler, sourceTypes } from './source-types.ts';
import type { YoutubeOptions } from './youtube.ts';

/**
 * Items taken from one fetch, newest first. Podcast feeds can list a thousand episodes; a new
 * source shouldn't flood its subscribers' streams with years of history.
 */
export const MAX_ITEMS_PER_FETCH = 200;

/** How long to leave a host alone after a 429 or 503 that doesn't say. */
const DEFAULT_BACKOFF_MS = 60_000;

export interface FetchFeedOptions extends Validators {
	pool?: HostPool;
	signal?: AbortSignal;
	timeoutMs?: number;
	dispatcher?: Dispatcher;
	now?: () => Date;
}

export type FeedResult =
	| { status: 'not_modified'; finalUrl: string; permanentUrl?: string }
	| {
			status: 'ok';
			feed: ParsedFeed;
			finalUrl: string;
			permanentUrl?: string;
			etag?: string;
			lastModified?: string;
			/**
			 * Merged into the source's config with the fetch: what a type keeps between fetches,
			 * such as a watched page's text (feeds/web-page.ts). A null value removes the key.
			 */
			state?: Record<string, unknown>;
	  };

/**
 * Fetches one URL through the pool's limits, and pauses the host after a 429 or 503. Writes
 * nothing. Throws FeedFetchError. Every source type fetches through this.
 */
export async function fetchThroughPool(
	url: string,
	options: FetchFeedOptions & Pick<FetchDocumentOptions, 'headers' | 'maxBytes'> = {}
): Promise<FetchedDocument> {
	const pool = options.pool ?? sharedPool();
	try {
		return await pool.run(url, () =>
			fetchDocument(url, {
				etag: options.etag,
				lastModified: options.lastModified,
				signal: options.signal,
				timeoutMs: options.timeoutMs,
				dispatcher: options.dispatcher,
				headers: options.headers,
				maxBytes: options.maxBytes
			})
		);
	} catch (error) {
		if (error instanceof FeedFetchError && (error.httpStatus === 429 || error.httpStatus === 503)) {
			pool.pauseHost(url, error.retryAfterMs ?? DEFAULT_BACKOFF_MS);
		}
		throw error;
	}
}

/**
 * Fetches and parses one feed URL, through the pool's limits. Writes nothing.
 * Throws FeedFetchError.
 */
export async function fetchFeed(url: string, options: FetchFeedOptions = {}): Promise<FeedResult> {
	const document = await fetchThroughPool(url, options);
	if (document.status === 'not_modified') return document;
	const feed = parseFeedDocument(document.body, {
		feedUrl: document.finalUrl,
		fetchedAt: options.now?.() ?? new Date()
	});
	return {
		status: 'ok',
		feed,
		finalUrl: document.finalUrl,
		permanentUrl: document.permanentUrl,
		etag: document.etag,
		lastModified: document.lastModified
	};
}

let pool: HostPool | undefined;
/** One pool per process, so every caller shares the per-host limits. */
export function sharedPool(): HostPool {
	pool ??= new HostPool(poolLimitsFromEnv());
	return pool;
}

export interface RefreshResult {
	sourceId: string;
	url: string;
	outcome: 'updated' | 'not_modified' | 'failed';
	/** Items stored by this fetch. */
	newItems: number;
	/** Items the feed listed. */
	feedItems: number;
	/** The new URL, when the feed moved permanently and the source was updated. */
	movedTo?: string;
	error?: {
		kind: FetchErrorKind;
		message: string;
		httpStatus?: number;
		retryAfterMs?: number;
	};
	/** Including the time spent waiting for the pool. */
	durationMs: number;
}

export interface RefreshOptions extends Omit<FetchFeedOptions, keyof Validators> {
	maxItems?: number;
	/** How the next fetch is scheduled (scheduler/interval.ts). */
	schedule?: Pick<ApplyScheduleInput, 'limits' | 'random'>;
	/** How YouTube video details are looked up (feeds/youtube.ts). */
	youtube?: YoutubeOptions;
	/** How GitHub's API is asked (feeds/github.ts). */
	github?: GithubOptions;
	/** Look up the share image of new items' pages (feeds/page-image.ts). Default true. */
	pageImages?: boolean;
}

/** Of `candidates`, the items this source doesn't have yet (by guid). */
function unknownItems(db: Db, sourceId: string, candidates: NewItem[]): NewItem[] {
	const known = new Set<string>();
	const guids = candidates.map((item) => item.guid);
	for (let i = 0; i < guids.length; i += 500) {
		const rows = db
			.select({ guid: items.guid })
			.from(items)
			.where(and(eq(items.sourceId, sourceId), inArray(items.guid, guids.slice(i, i + 500))))
			.all();
		for (const row of rows) known.add(row.guid);
	}
	return candidates.filter((item) => !known.has(item.guid));
}

/**
 * Drops items whose URL this source already has under another guid: feeds that rewrite
 * their guids (a CMS migration, a timestamp in the id) would otherwise repeat every post.
 * A URL the current fetch lists for several entries (changelogs, podcasts linking their
 * homepage) doesn't identify an item, so those are compared by guid only.
 */
export function dropKnownUrls(db: Db, sourceId: string, candidates: NewItem[]): NewItem[] {
	const counts = new Map<string, number>();
	for (const item of candidates)
		if (item.url) counts.set(item.url, (counts.get(item.url) ?? 0) + 1);
	const identifying = [...counts].filter(([, n]) => n === 1).map(([url]) => url);
	if (!identifying.length) return candidates;

	const known = new Map<string, string>();
	for (let i = 0; i < identifying.length; i += 500) {
		const rows = db
			.select({ url: items.url, guid: items.guid })
			.from(items)
			.where(
				and(
					eq(items.sourceId, sourceId),
					inArray(items.url, identifying.slice(i, i + 500)),
					// An account's carried copy (services/carried.ts) is not the post.
					notCarried
				)
			)
			.all();
		for (const row of rows) if (row.url) known.set(row.url, row.guid);
	}
	return candidates.filter((item) => {
		if (!item.url || counts.get(item.url) !== 1) return true;
		const guid = known.get(item.url);
		return guid === undefined || guid === item.guid;
	});
}

/**
 * Fetches one source and stores the result: new items for every subscriber, the feed's
 * title and site, the ETag / Last-Modified for next time, and the source's health.
 * Never throws for a failed fetch; the error is in the result and on the source row.
 */
export async function refreshSource(
	db: Db,
	sourceId: string,
	options: RefreshOptions = {}
): Promise<RefreshResult> {
	const source = db.select().from(sources).where(eq(sources.id, sourceId)).get();
	if (!source) throw new Error(`Source ${sourceId} not found`);
	const now = options.now ?? (() => new Date());
	const started = performance.now();
	const base = { sourceId, url: source.url, newItems: 0, feedItems: 0 };

	let result: FeedResult;
	try {
		result = await sourceTypeHandler(source.type).fetch(source, options);
	} catch (caught) {
		const error =
			caught instanceof FeedFetchError
				? caught
				: new FeedFetchError('network', (caught as Error)?.message ?? String(caught), {
						cause: caught
					});
		const failedAt = now();
		db.update(sources)
			.set({
				lastFetchedAt: failedAt,
				consecutiveFailures: sql`${sources.consecutiveFailures} + 1`,
				lastError: error.message
			})
			.where(eq(sources.id, sourceId))
			.run();
		sourceTypes[source.type]?.afterFailure?.(db, sourceId, error);
		applySchedule(db, sourceId, {
			...options.schedule,
			now: failedAt,
			failed: true,
			httpStatus: error.httpStatus,
			retryAfterMs: error.retryAfterMs
		});
		return {
			...base,
			outcome: 'failed',
			error: {
				kind: error.kind,
				message: error.message,
				httpStatus: error.httpStatus,
				retryAfterMs: error.retryAfterMs
			},
			durationMs: Math.round(performance.now() - started)
		};
	}

	const fetchedAt = now();
	const healthy = { lastFetchedAt: fetchedAt, consecutiveFailures: 0, lastError: null };

	// Items first: the validators are stored only after them, so a failed insert means a full
	// fetch next time, not a 304 that hides the items for good.
	const handler = sourceTypeHandler(source.type);
	const listed =
		result.status === 'ok'
			? result.feed.items
					.slice(0, options.maxItems ?? handler.maxItemsPerFetch ?? MAX_ITEMS_PER_FETCH)
					.map((item) => ({ ...item, guid: fetchedGuid(item.guid) }))
			: [];
	let candidates =
		handler.urlsIdentifyItems === false ? listed : dropKnownUrls(db, sourceId, listed);
	// New items only, so a refetch costs nothing: each type looks up what its fetch leaves out,
	// such as a YouTube video's duration or an article's share image (source-types.ts).
	if (candidates.length) {
		const fresh = unknownItems(db, sourceId, candidates);
		candidates =
			fresh.length && handler.prepare
				? await handler.prepare(fresh, {
						db,
						sourceId,
						pool: options.pool ?? sharedPool(),
						dispatcher: options.dispatcher,
						now,
						youtube: options.youtube,
						pageImages: options.pageImages
					})
				: fresh;
	}
	const newItems = candidates.length ? addItems(db, sourceId, candidates) : 0;
	handler.afterStore?.(db, sourceId, { newItems });

	// The old URL stays findable, e.g. for an OPML file exported before the move (findSource).
	const moveTo = (url: string) => {
		const previous = Array.isArray(source.config.previousUrls) ? source.config.previousUrls : [];
		return {
			url,
			config: { ...source.config, previousUrls: [...new Set([...previous, source.url])] }
		};
	};

	const movedTo = db.transaction((tx) => {
		let movedTo: string | undefined;
		if (result.permanentUrl && result.permanentUrl !== source.url) {
			// Two sources can't share a URL. If the target is already a source, keep the old URL.
			const taken = tx
				.select({ id: sources.id })
				.from(sources)
				.where(
					and(
						eq(sources.type, source.type),
						eq(sources.url, result.permanentUrl),
						ne(sources.id, sourceId)
					)
				)
				.get();
			if (!taken) movedTo = result.permanentUrl;
		}

		if (result.status === 'not_modified') {
			tx.update(sources)
				.set({ ...healthy, ...(movedTo ? moveTo(movedTo) : {}) })
				.where(eq(sources.id, sourceId))
				.run();
			return movedTo;
		}

		const moved = movedTo ? moveTo(movedTo) : undefined;
		// json_patch, so a concurrent change of the config (a new recipe) isn't overwritten.
		const state = result.state
			? moved
				? { config: { ...moved.config, ...result.state } }
				: { config: sql`json_patch(${sources.config}, ${JSON.stringify(result.state)})` }
			: {};
		tx.update(sources)
			.set({
				...healthy,
				...moved,
				...state,
				title: result.feed.title ?? source.title,
				siteUrl: result.feed.siteUrl ?? source.siteUrl,
				etag: result.etag ?? null,
				lastModified: result.lastModified ?? null
			})
			.where(eq(sources.id, sourceId))
			.run();
		return movedTo;
	}, IMMEDIATE);

	// Status and next fetch come from the posting history, which now includes the new items.
	applySchedule(db, sourceId, { ...options.schedule, now: fetchedAt, failed: false });

	if (result.status === 'not_modified') {
		return {
			...base,
			outcome: 'not_modified',
			movedTo,
			durationMs: Math.round(performance.now() - started)
		};
	}

	return {
		...base,
		outcome: 'updated',
		newItems,
		feedItems: result.feed.items.length,
		movedTo,
		durationMs: Math.round(performance.now() - started)
	};
}

/**
 * Refreshes several sources at once, within the pool's limits. Results come in the order
 * of `sourceIds`; `onResult` sees each as soon as it is done.
 */
export async function refreshSources(
	db: Db,
	sourceIds: string[],
	options: RefreshOptions & { onResult?: (result: RefreshResult) => void } = {}
): Promise<RefreshResult[]> {
	const { onResult, ...rest } = options;
	return Promise.all(
		sourceIds.map(async (id) => {
			const result = await refreshSource(db, id, rest);
			onResult?.(result);
			return result;
		})
	);
}
