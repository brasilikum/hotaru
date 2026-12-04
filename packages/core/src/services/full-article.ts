// Loading the full article for items whose feed only sends a teaser (SI-568): on request from
// the reader, and for new items of sources a subscriber set to "always".
import { and, eq } from 'drizzle-orm';
import type { Dispatcher } from 'undici';
import type { Db } from '../db/client.ts';
import { items, subscriptions } from '../db/schema.ts';
import { ExtractionError, extractArticle } from '../feeds/extract.ts';
import { htmlToText } from '../feeds/normalize.ts';
import type { HostPool } from '../feeds/pool.ts';
import { storeArticleText } from './item-text.ts';
import { getItem, type NewItem } from './items.ts';

export interface FullArticleOptions {
	dispatcher?: Dispatcher;
	pool?: HostPool;
	now?: () => Date;
}

export type FullArticleResult =
	{ ok: true } | { ok: false; reason: 'not_found' | 'no_link' | 'extraction'; message: string };

// Extractions in progress, so a double click or two readers fetch the page once.
const pending = new Map<string, Promise<FullArticleResult>>();

/**
 * Replaces an item's teaser with the full article from its page. The item is shared, so every
 * reader of the source gets it. Once loaded, it isn't fetched again. A failure is stored on the
 * item (`extraction_error`) and returned, with a message for the reader.
 */
export function loadFullArticle(
	db: Db,
	userId: string,
	itemId: string,
	options: FullArticleOptions = {}
): Promise<FullArticleResult> {
	const item = getItem(db, userId, itemId);
	if (!item) {
		return Promise.resolve({
			ok: false,
			reason: 'not_found',
			message: 'That item isn’t in your stream.'
		});
	}
	// Loaded already, unless the retention pruned it since (then it can be loaded again).
	if (item.contentExtractedAt && item.content) return Promise.resolve({ ok: true });
	if (!item.url) {
		return Promise.resolve({
			ok: false,
			reason: 'no_link',
			message: 'This item has no link to load the article from.'
		});
	}

	const running = pending.get(itemId);
	if (running) return running;
	const url = item.url;
	const existingText = htmlToText(item.content ?? item.excerpt);
	const job = (async (): Promise<FullArticleResult> => {
		try {
			const article = await extractArticle(url, { ...options, existingText });
			db.update(items)
				.set({
					content: article.content,
					contentExtractedAt: options.now?.() ?? new Date(),
					contentPrunedAt: null,
					extractionError: null
				})
				.where(eq(items.id, itemId))
				.run();
			// The AI stages read the article too from now on (SI-535).
			storeArticleText(db, itemId, article.content, options.now?.() ?? new Date());
			return { ok: true };
		} catch (error) {
			if (!(error instanceof ExtractionError)) throw error;
			db.update(items).set({ extractionError: error.message }).where(eq(items.id, itemId)).run();
			return { ok: false, reason: 'extraction', message: error.message };
		}
	})().finally(() => pending.delete(itemId));
	pending.set(itemId, job);
	return job;
}

/** Articles extracted per fetch of an "always" source, so a first fetch stays reasonable. */
export const FULL_ARTICLES_PER_FETCH = 10;
/** Only items this new get their article on arrival; older ones load on request. */
export const FULL_ARTICLE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** Feed content this long is already the article: no need to fetch the page. */
const ALREADY_FULL_CHARS = 3000;

/** Whether any subscriber of the source asked for full articles (and hasn't paused it). */
export function wantsFullArticles(db: Db, sourceId: string): boolean {
	return Boolean(
		db
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.where(
				and(
					eq(subscriptions.sourceId, sourceId),
					eq(subscriptions.fullArticle, true),
					eq(subscriptions.paused, false)
				)
			)
			.get()
	);
}

/**
 * For new items of an "always" source: the full article from each page, for the newest
 * recent items whose feed content is short. Items whose page fails keep the feed's text.
 */
export async function addFullArticles(
	newItems: NewItem[],
	options: FullArticleOptions = {}
): Promise<NewItem[]> {
	const now = options.now?.() ?? new Date();
	const candidates = newItems
		.filter(
			(item) =>
				item.url &&
				now.getTime() - item.publishedAt.getTime() < FULL_ARTICLE_MAX_AGE_MS &&
				htmlToText(item.content ?? item.excerpt).length < ALREADY_FULL_CHARS
		)
		.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
		.slice(0, FULL_ARTICLES_PER_FETCH);
	if (!candidates.length) return newItems;

	const extracted = new Map<NewItem, NewItem>();
	await Promise.all(
		candidates.map(async (item) => {
			try {
				const article = await extractArticle(item.url!, {
					...options,
					existingText: htmlToText(item.content ?? item.excerpt)
				});
				extracted.set(item, {
					...item,
					content: article.content,
					contentExtractedAt: now,
					// The page is at hand: its share image saves a second fetch for the card.
					imageUrl: item.imageUrl ?? article.image ?? null
				});
			} catch (error) {
				if (!(error instanceof ExtractionError)) throw error;
				extracted.set(item, { ...item, extractionError: error.message });
			}
		})
	);
	return newItems.map((item) => extracted.get(item) ?? item);
}
