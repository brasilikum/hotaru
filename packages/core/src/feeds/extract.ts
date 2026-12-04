// The full article behind a teaser (SI-568): fetch the item's page and extract its main text
// with Readability, the library behind Firefox's reader view, on a server-side DOM (linkedom).
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import type { Dispatcher } from 'undici';
import { FeedFetchError, fetchDocument } from './http.ts';
import { cleanHtml, htmlToText } from './normalize.ts';
import { pageImage } from './page-image.ts';
import type { HostPool } from './pool.ts';

/** Less text than this isn't an article: a teaser page, an index, an error page. */
export const MIN_ARTICLE_CHARS = 500;
/** The page must have clearly more text than the feed, or there's nothing to gain. */
const LONGER_BY = 1.2;
const MAX_PAGE_BYTES = 5 * 1024 * 1024;

export type ExtractionErrorKind = 'fetch' | 'not_html' | 'consent' | 'no_article' | 'not_longer';

/** Why the article couldn't be extracted, in words for the reader. */
export class ExtractionError extends Error {
	readonly kind: ExtractionErrorKind;
	constructor(kind: ExtractionErrorKind, message: string) {
		super(message);
		this.name = 'ExtractionError';
		this.kind = kind;
	}
}

/** linkedom's document stands in for the browser's, which Readability is typed for. */
type ReadabilityDocument = ConstructorParameters<typeof Readability>[0];

export interface ExtractOptions {
	/** Text the item already has (feed content or excerpt): the article must be longer. */
	existingText?: string | null;
	dispatcher?: Dispatcher;
	pool?: HostPool;
}

export interface ExtractedArticle {
	/** Sanitized HTML, like feed content. */
	content: string;
	/** Length of its plain text. */
	textLength: number;
	/** Where the article was found, after redirects. */
	url: string;
	/** The page's share image (Open Graph, Twitter card), if it declares one. */
	image?: string;
}

/** Redirect targets that are a cookie-consent or privacy page, not the article. */
const CONSENT = /consent|zustimmung|cookie|privacy-gate|gdpr|datenschutz/i;

/**
 * Fetches the page and extracts its main article. Throws ExtractionError with a message for
 * the reader. The message never includes an address: the URL is the user's own input.
 */
export async function extractArticle(
	url: string,
	options: ExtractOptions = {}
): Promise<ExtractedArticle> {
	let page;
	try {
		const request = () =>
			fetchDocument(url, {
				dispatcher: options.dispatcher,
				maxBytes: MAX_PAGE_BYTES,
				headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' }
			});
		page = await (options.pool ? options.pool.run(url, request) : request());
	} catch (error) {
		throw new ExtractionError('fetch', fetchFailure(error));
	}
	if (page.status !== 'ok') throw new ExtractionError('fetch', 'The site sent nothing.');
	if (!/html/i.test(page.contentType)) {
		throw new ExtractionError(
			'not_html',
			'The link isn’t a web page, so there’s no article to load.'
		);
	}

	const original = new URL(url);
	const final = new URL(page.finalUrl);
	const redirected = final.pathname !== original.pathname || final.host !== original.host;
	if (redirected && CONSENT.test(final.host + final.pathname)) {
		throw new ExtractionError(
			'consent',
			'The site shows a cookie-consent page instead of the article.'
		);
	}

	const { document } = parseHTML(page.body);
	const article = new Readability(document as unknown as ReadabilityDocument, {
		charThreshold: MIN_ARTICLE_CHARS
	}).parse();
	const content = article?.content ? cleanHtml(article.content, page.finalUrl) : undefined;
	const text = htmlToText(content);
	if (!content || text.length < MIN_ARTICLE_CHARS) {
		throw new ExtractionError(
			'no_article',
			'No article found on the page. It may be behind a paywall or a login.'
		);
	}
	const existing = options.existingText?.length ?? 0;
	if (text.length < existing * LONGER_BY) {
		throw new ExtractionError('not_longer', 'The page has no more text than the feed.');
	}
	return {
		content,
		textLength: text.length,
		url: page.finalUrl,
		image: pageImage(page.body, page.finalUrl)
	};
}

/** What went wrong with the fetch, without the address. */
function fetchFailure(error: unknown): string {
	if (!(error instanceof FeedFetchError)) return 'The page couldn’t be loaded.';
	switch (error.kind) {
		case 'blocked':
			return 'That address points to a private network, which Hotaru doesn’t fetch.';
		case 'http':
			return error.httpStatus
				? `The site answered with HTTP ${error.httpStatus}.`
				: 'The page couldn’t be loaded.';
		case 'timeout':
			return 'The site didn’t answer in time.';
		case 'too_large':
			return 'The page is too large to read.';
		default:
			return 'The site couldn’t be reached.';
	}
}
