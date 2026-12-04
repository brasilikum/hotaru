// Turning a feed document (RSS 2.0, RSS 1.0/RDF, Atom, JSON Feed) into normalized items.
import { createHash } from 'node:crypto';
import {
	DetectError,
	parseFeed,
	type AtomFeed,
	type JsonFeed,
	type MediaNs,
	type RdfFeed,
	type RssFeed
} from 'feedsmith';
import type { ItemMedia } from '../db/schema.ts';
import type { NewItem } from '../services/items.ts';
import { FeedFetchError } from './http.ts';
import {
	absoluteUrl,
	canonicalUrl,
	cleanHtml,
	htmlToText,
	parseDate,
	truncate,
	firstContentImage
} from './normalize.ts';

export type FeedFormat = 'rss' | 'atom' | 'rdf' | 'json';
/**
 * What a source's items were read from: a feed format, GitHub's releases, a JSON API (SI-557),
 * or a web page read with a recipe (SI-556).
 */
export type SourceFormat = FeedFormat | 'github' | 'api' | 'web';

export interface ParsedFeed {
	format: SourceFormat;
	title?: string;
	/** The human-facing site. */
	siteUrl?: string;
	/** Normalized, newest first, at most one per guid. */
	items: NewItem[];
}

export interface ParseOptions {
	/** Where the document came from (after redirects). Base for relative links. */
	feedUrl: string;
	/** Used as the date of items that state none. */
	fetchedAt: Date;
}

/** Longest item title kept. Some feeds put the whole post in the title. */
const MAX_TITLE = 500;

/**
 * What every format has in common, before normalizing. Other source types (GitHub releases,
 * JSON APIs) build these too, so their items are normalized the same way.
 */
export interface RawEntry {
	guid?: string;
	link?: string;
	title?: string;
	titleIsHtml: boolean;
	author?: string;
	summary?: string;
	content?: string;
	published?: string;
	updated?: string;
	image?: string;
	media: ItemMedia[];
}

export const textToHtml = (text: string) =>
	text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.split(/\n{2,}/)
		.map((paragraph) => `<p>${paragraph.trim().replace(/\n/g, '<br>')}</p>`)
		.join('');

export const looksLikeHtml = (value: string) => /<\/?[a-z][\s\S]*>/i.test(value);

/** Atom says what a text is; many feeds don't, or declare text and send HTML. */
function atomText(text: { value?: string; type?: string } | undefined): string | undefined {
	if (!text?.value) return undefined;
	if (text.type === 'html' || text.type === 'xhtml' || looksLikeHtml(text.value)) return text.value;
	return textToHtml(text.value);
}

/** "jane@example.com (Jane Doe)" → "Jane Doe". */
function personName(value: string | undefined): string | undefined {
	const text = value?.trim();
	if (!text) return undefined;
	const inParens = /^\S+@\S+\s*\((.+)\)$/.exec(text)?.[1];
	if (inParens) return inParens.trim();
	return /^\S+@\S+$/.test(text) ? undefined : text;
}

function mediaFrom(ns: MediaNs.ItemOrFeed | undefined) {
	const media: ItemMedia[] = [];
	let image: string | undefined;
	if (!ns) return { media, image };
	const thumbnails = [
		...(ns.thumbnails ?? []),
		...(ns.groups ?? []).flatMap((g) => g.thumbnails ?? [])
	];
	const contents = [...(ns.contents ?? []), ...(ns.groups ?? []).flatMap((g) => g.contents ?? [])];
	for (const content of contents) {
		if (!content.url) continue;
		const medium = content.medium ?? content.type?.split('/')[0];
		if (medium === 'image') {
			image ??= content.url;
			continue;
		}
		if (medium === 'audio' || medium === 'video') {
			media.push({
				type: content.type ?? medium,
				url: content.url,
				durationSeconds: content.duration,
				width: content.width,
				height: content.height
			});
		}
	}
	image ??= thumbnails.find((t) => t.url)?.url;
	return { media, image };
}

function enclosureMedia(
	enclosures: Array<{ url?: string; type?: string; length?: number }> | undefined,
	durationSeconds: number | undefined
) {
	const media: ItemMedia[] = [];
	let image: string | undefined;
	for (const enclosure of enclosures ?? []) {
		if (!enclosure.url) continue;
		if (enclosure.type?.startsWith('image/')) image ??= enclosure.url;
		else media.push({ type: enclosure.type, url: enclosure.url, durationSeconds });
	}
	return { media, image };
}

function fromRss(item: RssFeed.Item<string>): RawEntry {
	const fromMedia = mediaFrom(item.media);
	const fromEnclosures = enclosureMedia(item.enclosures, item.itunes?.duration);
	const guid = item.guid?.value;
	return {
		guid,
		// A permalink guid is the link when <link> is missing.
		link: item.link ?? (item.guid?.isPermaLink !== false ? absoluteUrl(guid) : undefined),
		title: item.title ?? item.dc?.titles?.[0],
		titleIsHtml: true,
		author:
			personName(item.authors?.[0]?.name ?? item.authors?.[0]?.email) ??
			item.dc?.creators?.[0] ??
			item.itunes?.author,
		summary: item.description ?? item.itunes?.summary,
		content: item.content?.encoded,
		published: item.pubDate ?? item.dc?.dates?.[0] ?? item.dcterms?.issued?.[0],
		updated: item.dcterms?.modified?.[0],
		image: fromMedia.image ?? fromEnclosures.image ?? item.itunes?.image,
		media: [...fromEnclosures.media, ...fromMedia.media]
	};
}

function fromRdf(item: RdfFeed.Item<string>): RawEntry {
	const fromMedia = mediaFrom(item.media);
	return {
		guid: item.rdf?.about ?? item.link,
		link: item.link ?? item.rdf?.about,
		title: item.title ?? item.dc?.titles?.[0],
		titleIsHtml: true,
		author: item.dc?.creators?.[0],
		summary: item.description ?? item.dc?.descriptions?.[0],
		content: item.content?.encoded,
		published: item.dc?.dates?.[0] ?? item.dcterms?.issued?.[0],
		updated: item.dcterms?.modified?.[0],
		image: fromMedia.image,
		media: fromMedia.media
	};
}

function atomLink(links: Array<{ href?: string; rel?: string; type?: string }> | undefined) {
	const usable = (links ?? []).filter((l) => l.href);
	return (
		usable.find(
			(l) => (l.rel ?? 'alternate') === 'alternate' && (!l.type || l.type.includes('html'))
		)?.href ??
		usable.find((l) => (l.rel ?? 'alternate') === 'alternate')?.href ??
		usable.find((l) => l.rel !== 'self' && l.rel !== 'enclosure' && l.rel !== 'replies')?.href
	);
}

function fromAtom(entry: AtomFeed.Entry<string>, feedAuthor: string | undefined): RawEntry {
	const fromMedia = mediaFrom(entry.media);
	const enclosures = (entry.links ?? [])
		.filter((l) => l.rel === 'enclosure' && l.href)
		.map((l) => ({ url: l.href, type: l.type, length: l.length }));
	const fromEnclosures = enclosureMedia(enclosures, entry.itunes?.duration);
	const group = entry.media?.groups?.[0];
	return {
		guid: entry.id,
		link: atomLink(entry.links),
		title: atomText(entry.title as AtomFeed.Text | undefined),
		titleIsHtml: true,
		author: entry.authors?.[0]?.name ?? entry.dc?.creators?.[0] ?? feedAuthor,
		summary:
			atomText(entry.summary) ??
			(group?.description?.value ? textToHtml(group.description.value) : undefined),
		content: entry.content?.src ? undefined : atomText(entry.content),
		published: entry.published ?? entry.dc?.dates?.[0],
		updated: entry.updated as string | undefined,
		image: fromMedia.image ?? fromEnclosures.image ?? entry.itunes?.image,
		media: [...fromEnclosures.media, ...fromMedia.media]
	};
}

function fromJson(item: JsonFeed.Item<string>, feedAuthor: string | undefined): RawEntry {
	const media: ItemMedia[] = [];
	let image = item.image ?? item.banner_image;
	for (const attachment of item.attachments ?? []) {
		if (!attachment.url) continue;
		if (attachment.mime_type?.startsWith('image/')) image ??= attachment.url;
		else
			media.push({
				type: attachment.mime_type,
				url: attachment.url,
				durationSeconds: attachment.duration_in_seconds
			});
	}
	return {
		guid: item.id != null ? String(item.id) : undefined,
		link: item.url ?? item.external_url,
		title: item.title,
		titleIsHtml: false,
		author: item.authors?.[0]?.name ?? feedAuthor,
		summary: item.summary ? textToHtml(item.summary) : undefined,
		content: item.content_html ?? (item.content_text ? textToHtml(item.content_text) : undefined),
		published: item.date_published,
		updated: item.date_modified,
		image,
		media
	};
}

/** A stable id for entries that have neither a guid nor a link. */
function contentHash(entry: RawEntry): string {
	const hash = createHash('sha256')
		.update(
			[entry.title ?? '', entry.published ?? '', entry.summary ?? entry.content ?? ''].join('\n')
		)
		.digest('hex');
	return `hash:${hash.slice(0, 32)}`;
}

function normalize(
	entry: RawEntry,
	base: string,
	fallbackDate: Date,
	now: Date
): NewItem | undefined {
	const url = canonicalUrl(entry.link, base);
	const content = cleanHtml(entry.content ?? entry.summary, url ?? base);
	const summaryText = htmlToText(entry.summary ?? entry.content);
	const excerpt = summaryText ? truncate(summaryText) : undefined;
	const titleText = entry.titleIsHtml
		? htmlToText(entry.title)
		: (entry.title ?? '').replace(/\s+/g, ' ').trim();
	const title = truncate(
		titleText || (excerpt ? truncate(summaryText, 120) : '') || url || '',
		MAX_TITLE
	);
	if (!title && !content) return undefined;

	const guid = entry.guid?.trim() || url || contentHash(entry);
	const stated = parseDate(entry.published) ?? parseDate(entry.updated);
	let publishedAt = stated ?? fallbackDate;
	// Future dates (scheduled posts, events, wrong zones) would pin an item to the top.
	if (publishedAt > now) publishedAt = now;

	const media = entry.media
		.map((m) => ({ ...m, url: absoluteUrl(m.url, url ?? base) }))
		.filter((m) => m.url)
		.map(
			(m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined)) as ItemMedia
		);

	return {
		guid,
		url: url ?? null,
		title: title || '(untitled)',
		author: entry.author ? htmlToText(entry.author) || null : null,
		excerpt: excerpt ?? null,
		content: content ?? null,
		// The feed's own media first, then the first large image in the content (SI-527).
		imageUrl: absoluteUrl(entry.image ?? firstContentImage(content), url ?? base) ?? null,
		media: media.length ? media : null,
		publishedAt,
		undated: !stated
	};
}

const HTML_DOCUMENT =
	/^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html[\s>]|head[\s>]|body[\s>])/i;

/**
 * Parses a feed document. Throws FeedFetchError `not_feed` for HTML pages and other
 * non-feeds, and `parse` for feeds too broken to read.
 */
export function parseFeedDocument(body: string, options: ParseOptions): ParsedFeed {
	const { feedUrl, fetchedAt } = options;
	if (HTML_DOCUMENT.test(body)) {
		throw new FeedFetchError('not_feed', 'The URL returns an HTML page, not a feed');
	}

	let parsed: ReturnType<typeof parseFeed>;
	try {
		parsed = parseFeed(body);
	} catch (error) {
		if (error instanceof DetectError || /unrecognized/i.test(String((error as Error).message))) {
			throw new FeedFetchError('not_feed', 'The URL does not return a feed', { cause: error });
		}
		throw new FeedFetchError('parse', `The feed can't be read: ${(error as Error).message}`, {
			cause: error
		});
	}

	let title: string | undefined;
	let siteLink: string | undefined;
	let entries: RawEntry[];
	switch (parsed.format) {
		case 'rss': {
			const feed = parsed.feed as RssFeed.Feed<string>;
			title = htmlToText(feed.title);
			siteLink = feed.link ?? atomLink(feed.atom?.links);
			entries = (feed.items ?? []).map(fromRss);
			break;
		}
		case 'rdf': {
			const feed = parsed.feed as RdfFeed.Feed<string>;
			title = htmlToText(feed.title);
			siteLink = feed.link;
			entries = (feed.items ?? []).map(fromRdf);
			break;
		}
		case 'atom': {
			const feed = parsed.feed as AtomFeed.Feed<string>;
			title = feed.title ? htmlToText(atomText(feed.title as AtomFeed.Text)) : undefined;
			siteLink = atomLink(feed.links);
			const author = feed.authors?.[0]?.name;
			entries = (feed.entries ?? []).map((entry) => fromAtom(entry, author));
			break;
		}
		case 'json': {
			const feed = parsed.feed as JsonFeed.Feed<string>;
			title = feed.title?.replace(/\s+/g, ' ').trim();
			siteLink = feed.home_page_url;
			const author = feed.authors?.[0]?.name;
			entries = (feed.items ?? []).map((item) => fromJson(item, author));
			break;
		}
		default:
			throw new FeedFetchError('not_feed', 'The URL does not return a feed');
	}

	const siteUrl = absoluteUrl(siteLink, feedUrl);
	return {
		format: parsed.format,
		title: title || undefined,
		siteUrl,
		items: normalizeEntries(entries, siteUrl ?? feedUrl, fetchedAt)
	};
}

/**
 * Normalizes raw entries into items: absolute, cleaned, dated, at most one per guid, newest
 * first. `base` resolves relative links. Undated entries keep their order, each a second older
 * than the one above.
 */
export function normalizeEntries(entries: RawEntry[], base: string, fetchedAt: Date): NewItem[] {
	const seen = new Set<string>();
	const items: NewItem[] = [];
	entries.forEach((entry, index) => {
		const fallback = new Date(fetchedAt.getTime() - index * 1000);
		const item = normalize(entry, base, fallback, fetchedAt);
		if (!item || seen.has(item.guid)) return;
		seen.add(item.guid);
		items.push(item);
	});
	items.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
	return items;
}
