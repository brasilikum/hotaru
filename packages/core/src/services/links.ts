// Adding a link by hand (SI-557): paste a URL, and its page is an item in your stream that goes
// through the pipeline like any other. The items belong to a source of the user's own, of type
// `link`, which is never fetched. docs/source-types.md#added-links
import { Readability } from '@mozilla/readability';
import { and, eq, sql } from 'drizzle-orm';
import { parseHTML } from 'linkedom';
import type { Dispatcher } from 'undici';
import type { Db } from '../db/client.ts';
import { items, sources, subscriptions, userItems } from '../db/schema.ts';
import { normalizeInputUrl } from '../feeds/discover.ts';
import { MIN_ARTICLE_CHARS } from '../feeds/extract.ts';
import { canonicalUrl, cleanHtml, htmlToText, truncate } from '../feeds/normalize.ts';
import { pageImage } from '../feeds/page-image.ts';
import type { HostPool } from '../feeds/pool.ts';
import { fetchThroughPool } from '../feeds/refresh.ts';
import { addItems, type NewItem } from './items.ts';
import { storeArticleText } from './item-text.ts';
import { assertStorage, forgetQuotaUsage } from './quotas.ts';
import { findSource, subscribe } from './sources.ts';

/** The title of every user's links source. Users can rename it like any source. */
export const LINKS_TITLE = 'Added links';
const MAX_PAGE_BYTES = 5 * 1024 * 1024;
const MAX_TITLE = 500;

/** The URL of a user's links source. Not an address: it is never fetched. */
export function linksSourceUrl(userId: string): string {
	return `hotaru:links/${userId}`;
}

export interface AddLinkOptions {
	pool?: HostPool;
	dispatcher?: Dispatcher;
	now?: () => Date;
}

export interface AddLinkResult {
	itemId: string;
	title: string;
	/** False: the link was added before; it stays where it is. */
	created: boolean;
}

/**
 * Adds the page at a URL to the user's stream as an item: its title, description, share image
 * and, when the page has one, the article. The pipeline picks it up like a fetched item. A link
 * added before isn't added again. Throws DiscoveryError for an address that isn't http(s), and
 * FeedFetchError when the page can't be fetched (nothing is kept then).
 */
export async function addLink(
	db: Db,
	userId: string,
	input: string,
	options: AddLinkOptions = {}
): Promise<AddLinkResult> {
	const url = normalizeInputUrl(input);
	const sourceId = linksSource(db, userId);
	const known = findLink(db, sourceId, canonicalUrl(url) ?? url);
	if (known) return { ...restore(db, userId, known), created: false };

	// A new link must fit the account's storage quota (SI-563).
	assertStorage(db, userId);
	const now = options.now?.() ?? new Date();
	const item = await fetchLinkItem(url, { ...options, now });
	const again = findLink(db, sourceId, item.guid);
	if (again) return { ...restore(db, userId, again), created: false };

	addItems(db, sourceId, [item]);
	forgetQuotaUsage(userId);
	const added = findLink(db, sourceId, item.guid)!;
	// The AI stages read the article as it is, without fetching the page again (SI-535).
	if (item.contentExtractedAt && item.content) {
		storeArticleText(db, added.itemId, item.content, now);
	}
	return { ...added, created: true };
}

/**
 * The user's links source, made on first use with a subscription that skips the AI gate: a
 * link the user added on purpose is never filtered out.
 */
function linksSource(db: Db, userId: string): string {
	const url = linksSourceUrl(userId);
	const existing = findSource(db, 'link', url);
	const followed =
		existing &&
		db
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.where(and(eq(subscriptions.userId, userId), eq(subscriptions.sourceId, existing.id)))
			.get();
	if (followed) return existing.id;

	// New, or followed again after an unsubscribe.
	const { source, subscription } = subscribe(db, userId, { type: 'link', url });
	if (!source.title) {
		db.update(sources).set({ title: LINKS_TITLE }).where(eq(sources.id, source.id)).run();
	}
	db.update(subscriptions)
		.set({ alwaysShow: true })
		.where(eq(subscriptions.id, subscription.id))
		.run();
	return source.id;
}

/**
 * A link added before is in the user's stream again, if an unsubscribe from the links source
 * took it out. It keeps its place: the time it was first added.
 */
function restore<T extends { itemId: string }>(db: Db, userId: string, link: T): T {
	db.run(sql`
		insert into ${userItems} (user_id, item_id, published_at)
		select ${userId}, ${items.id}, ${items.publishedAt} from ${items} where ${items.id} = ${link.itemId}
		on conflict do nothing
	`);
	return link;
}

function findLink(db: Db, sourceId: string, guid: string) {
	const row = db
		.select({ itemId: items.id, title: items.title })
		.from(items)
		.where(and(eq(items.sourceId, sourceId), eq(items.guid, guid)))
		.get();
	return row;
}

/**
 * The item for a page: fetched once, read for its title, description, author, date, share
 * image and article. A link that isn't a web page (a PDF, an image) becomes an item with its
 * address as the title. Throws FeedFetchError.
 */
export async function fetchLinkItem(
	url: string,
	options: Omit<AddLinkOptions, 'now'> & { now: Date }
): Promise<NewItem> {
	const page = await fetchThroughPool(url, {
		pool: options.pool,
		dispatcher: options.dispatcher,
		maxBytes: MAX_PAGE_BYTES,
		headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' }
	});
	const finalUrl = page.status === 'ok' ? page.finalUrl : url;
	const guid = canonicalUrl(finalUrl) ?? finalUrl;
	const base: NewItem = {
		guid,
		url: guid,
		title: fallbackTitle(guid),
		// Added now: it goes to the top of the stream, whenever the page was written.
		publishedAt: options.now
	};
	if (page.status !== 'ok' || !/html/i.test(page.contentType)) return base;

	const { document } = parseHTML(page.body);
	const meta = (...names: string[]) => {
		for (const name of names) {
			const value = document
				.querySelector(`meta[property="${name}"], meta[name="${name}"]`)
				?.getAttribute('content')
				?.trim();
			if (value) return value;
		}
		return undefined;
	};
	const title =
		meta('og:title', 'twitter:title') ?? document.querySelector('title')?.textContent?.trim();
	const description = meta('og:description', 'twitter:description', 'description');
	const author = meta('author', 'article:author');
	const image = pageImage(page.body, finalUrl);

	let content: string | undefined;
	try {
		type ReadabilityDocument = ConstructorParameters<typeof Readability>[0];
		const article = new Readability(document as unknown as ReadabilityDocument, {
			charThreshold: MIN_ARTICLE_CHARS
		}).parse();
		const cleaned = article?.content ? cleanHtml(article.content, finalUrl) : undefined;
		if ((htmlToText(cleaned)?.length ?? 0) >= MIN_ARTICLE_CHARS) content = cleaned;
	} catch {
		// A page Readability can't read keeps its description.
	}

	const excerptText = description ?? htmlToText(content);
	return {
		...base,
		title: truncate(htmlToText(title) || base.title, MAX_TITLE),
		author: author ?? null,
		excerpt: excerptText ? truncate(excerptText) : null,
		content: content ?? null,
		imageUrl: image ?? null,
		contentExtractedAt: content ? options.now : null
	};
}

/** "example.com/some/page" for a page without a title. */
function fallbackTitle(url: string): string {
	try {
		const { host, pathname } = new URL(url);
		return `${host.replace(/^www\./, '')}${pathname === '/' ? '' : pathname}`;
	} catch {
		return url;
	}
}
