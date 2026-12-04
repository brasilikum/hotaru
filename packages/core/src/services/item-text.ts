// The text the AI stages read (SI-535): the article behind a teaser, a video's transcript, or
// the feed's own text when nothing better can be had. Runs as the pipeline's `extract` stage.
// docs/extraction.md
import { and, desc, eq, gte, isNotNull, sql } from 'drizzle-orm';
import type { Dispatcher } from 'undici';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { items, sources, subscriptions, type TextSource } from '../db/schema.ts';
import { ExtractionError, extractArticle } from '../feeds/extract.ts';
import { htmlToText } from '../feeds/normalize.ts';
import type { HostPool } from '../feeds/pool.ts';
import { robotsVerdict } from '../feeds/robots.ts';
import { fetchTranscript, TranscriptError, type TranscriptOptions } from '../feeds/transcript.ts';
import { videoIdOf } from '../feeds/youtube.ts';
import { scriptLanguage } from './script.ts';

/** Feed text this long is already the article: the page isn't fetched. */
export const FEED_IS_ARTICLE_CHARS = 3000;
/** Words per minute for reading times. */
export const WORDS_PER_MINUTE = 230;

export interface ItemTextOptions {
	dispatcher?: Dispatcher;
	pool?: HostPool;
	transcript?: Pick<TranscriptOptions, 'fetch' | 'playerUrl'>;
	signal?: AbortSignal;
	now?: () => Date;
	/** Ask the site's robots.txt before fetching a page. Default true. */
	robots?: boolean;
}

export interface ItemTextResult {
	source: TextSource;
	wordCount: number;
	/** Why nothing better than the feed's text was found: the page or transcript failed. */
	failure?: string;
	/** A video's transcript: YouTube's automatic captions. */
	generated?: boolean;
}

export function countWords(text: string): number {
	return text.split(/\s+/).filter(Boolean).length;
}

/** Minutes to read `wordCount` words, at least 1. Null when unknown. */
export function readingMinutes(wordCount: number | null | undefined): number | null {
	return wordCount ? Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)) : null;
}

/**
 * Finds the best text for an item and stores it (`text`, `text_source`, `word_count`). An
 * article found on the page also replaces the item's content, as "Load full article" does
 * (SI-568). Returns undefined when the item is gone. Never throws for a page or transcript
 * that fails: the item keeps the feed's text, and the failure is stored in `extraction_error`.
 */
export async function extractItemText(
	db: Db,
	itemId: string,
	options: ItemTextOptions = {}
): Promise<ItemTextResult | undefined> {
	const item = db
		.select({
			id: items.id,
			guid: items.guid,
			url: items.url,
			title: items.title,
			content: items.content,
			excerpt: items.excerpt,
			imageUrl: items.imageUrl,
			contentExtractedAt: items.contentExtractedAt,
			sourceType: sources.type
		})
		.from(items)
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.where(eq(items.id, itemId))
		.get();
	if (!item) return undefined;
	const now = options.now?.() ?? new Date();
	const feedText = htmlToText(item.content ?? item.excerpt) ?? '';

	let text = feedText;
	let source: TextSource = 'feed';
	let failure: string | undefined;
	let generated: boolean | undefined;
	const contentUpdate: Partial<typeof items.$inferInsert> = {};

	const videoId = item.sourceType === 'youtube' ? videoIdOf(item) : undefined;
	if (item.sourceType === 'youtube') {
		source = 'description';
		if (!videoId) failure = 'No video ID in the link.';
		else {
			try {
				const transcript = await fetchTranscript(videoId, {
					language: scriptLanguage(item.title ?? ''),
					...options.transcript,
					signal: options.signal
				});
				text = transcript.text;
				source = 'transcript';
				generated = transcript.generated;
			} catch (error) {
				if (!(error instanceof TranscriptError)) throw error;
				failure = error.message;
			}
		}
	} else if (item.contentExtractedAt && item.content) {
		// Loaded already (an "always" source, or the reader's button).
		source = 'article';
	} else if (feedText.length >= FEED_IS_ARTICLE_CHARS) {
		source = 'feed';
	} else if (!item.url) {
		source = 'feed';
	} else {
		const verdict =
			options.robots === false
				? 'allowed'
				: await robotsVerdict(item.url, { dispatcher: options.dispatcher, pool: options.pool });
		if (verdict === 'disallowed') failure = 'The site’s robots.txt asks not to fetch the page.';
		else if (verdict === 'unreachable')
			failure = 'The site couldn’t be reached: its robots.txt didn’t load.';
		else {
			try {
				const article = await extractArticle(item.url, { ...options, existingText: feedText });
				text = htmlToText(article.content);
				source = 'article';
				Object.assign(contentUpdate, {
					content: article.content,
					contentExtractedAt: now,
					contentPrunedAt: null,
					imageUrl: item.imageUrl ?? article.image ?? null
				});
			} catch (error) {
				if (!(error instanceof ExtractionError)) throw error;
				// The feed has as much as the page: not a failure.
				if (error.kind !== 'not_longer') failure = error.message;
			}
		}
	}

	// Read again before writing, in one transaction: the reader's "Load full article" may have
	// stored the article while this waited for the page. Its article wins over the feed's text.
	return db.transaction((tx) => {
		const current = tx
			.select({ content: items.content, contentExtractedAt: items.contentExtractedAt })
			.from(items)
			.where(eq(items.id, itemId))
			.get();
		if (!current) return undefined;
		if (
			source !== 'article' &&
			item.sourceType !== 'youtube' &&
			current.contentExtractedAt &&
			current.content
		) {
			text = htmlToText(current.content);
			source = 'article';
			failure = undefined;
		}
		const wordCount = countWords(text);
		tx.update(items)
			.set({
				...(source === 'article' && current.contentExtractedAt ? {} : contentUpdate),
				text: text || null,
				textSource: source,
				wordCount,
				textExtractedAt: now,
				extractionError: failure ?? null
			})
			.where(eq(items.id, itemId))
			.run();
		return { source, wordCount, failure, generated };
	}, IMMEDIATE);
}

/**
 * Stores an article the reader loaded (SI-568) as the item's text too, so the AI stages read
 * it on their next run. Called by loadFullArticle.
 */
export function storeArticleText(db: Db, itemId: string, content: string, now: Date) {
	const text = htmlToText(content);
	db.update(items)
		.set({ text, textSource: 'article', wordCount: countWords(text), textExtractedAt: now })
		.where(eq(items.id, itemId))
		.run();
}

export interface SourceExtraction {
	sourceId: string;
	title: string;
	/** Items the extract stage ran for in the last 30 days. */
	items: number;
	/** Of those, items left with the feed's text or a video's description because of a failure. */
	failed: number;
	lastError: string | null;
}

/**
 * The user's sources whose pages or transcripts failed in the last 30 days, most failures
 * first: "extraction failures are logged per source".
 */
export function extractionFailures(db: Db, userId: string, now = new Date()): SourceExtraction[] {
	const since = new Date(now.getTime() - 30 * 86_400_000);
	const failed = sql<number>`sum(case when ${items.extractionError} is not null then 1 else 0 end)`;
	const rows = db
		.select({
			sourceId: sources.id,
			title: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
			items: sql<number>`count(*)`,
			failed,
			// The newest failure's message.
			lastError: sql<string | null>`(
				select i2.extraction_error from ${items} i2
				where i2.source_id = ${sources.id} and i2.extraction_error is not null
					and i2.text_extracted_at is not null
				order by i2.text_extracted_at desc limit 1
			)`
		})
		.from(items)
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.innerJoin(
			subscriptions,
			and(eq(subscriptions.sourceId, sources.id), eq(subscriptions.userId, userId))
		)
		.where(and(isNotNull(items.textExtractedAt), gte(items.textExtractedAt, since)))
		.groupBy(sources.id)
		.having(sql`${failed} > 0`)
		.orderBy(desc(failed))
		.all();
	return rows;
}
