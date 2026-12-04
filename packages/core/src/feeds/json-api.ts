// A JSON API as a source type (SI-557): a URL and a field mapping in JSONPath that says where
// the items are and which field is the title, the link, the date… docs/source-types.md
import { createHash } from 'node:crypto';
import { DiscoveryError } from './discover.ts';
import { FeedFetchError } from './http.ts';
import { JsonPathError, parseJsonPath, queryJsonPath } from './jsonpath.ts';
import { looksLikeHtml, normalizeEntries, textToHtml, type RawEntry } from './parse.ts';
import { fetchThroughPool, type FeedResult, type FetchFeedOptions } from './refresh.ts';

/** The fields of an item a mapping can fill. `title` or `url` is needed. */
export const API_ITEM_FIELDS = [
	'id',
	'title',
	'url',
	'content',
	'summary',
	'date',
	'author',
	'image'
] as const;
export type ApiItemField = (typeof API_ITEM_FIELDS)[number];

/**
 * Where a JSON API's items are, and which field of an item is which, in JSONPath
 * (feeds/jsonpath.ts). `items` is read from the whole answer; the fields from each item.
 */
export interface ApiMapping {
	/** The list of items, such as `$.data.posts`. `$`: the answer itself is the list. */
	items: string;
	fields: Partial<Record<ApiItemField, string>>;
}

/** Longest path accepted, per field. */
const MAX_PATH = 300;
/** An API answer is data, not a feed archive; this is plenty. */
const MAX_API_BYTES = 10 * 1024 * 1024;
/** The source URL's fragment that tells mappings of one API apart. */
const FRAGMENT = 'hotaru-mapping=';

/**
 * Checks and tidies a mapping: trimmed paths, empty fields left out, every path in the
 * supported subset. Throws DiscoveryError with a message for people.
 */
export function normalizeApiMapping(input: {
	items?: string | null;
	fields?: Partial<Record<string, string | null | undefined>> | null;
}): ApiMapping {
	const check = (label: string, path: string) => {
		if (path.length > MAX_PATH) throw new DiscoveryError(`The path for ${label} is too long.`);
		try {
			parseJsonPath(path);
		} catch (error) {
			if (error instanceof JsonPathError) throw new DiscoveryError(error.message);
			throw error;
		}
		return path;
	};
	const items = check('the items', input.items?.trim() || '$');
	const fields: ApiMapping['fields'] = {};
	for (const field of API_ITEM_FIELDS) {
		const path = input.fields?.[field]?.trim();
		if (path) fields[field] = check(field, path);
	}
	if (!fields.title && !fields.url) {
		throw new DiscoveryError('Map at least the title or the link of an item.');
	}
	return { items, fields };
}

/**
 * The source URL of an API with a mapping: the API's address, with a fragment that stands for
 * the mapping. Sources are shared by URL, so two users who map one API differently get two
 * sources, and the same mapping is one. Fragments never reach the server.
 */
export function apiSourceUrl(url: string, mapping: ApiMapping): string {
	const address = new URL(url);
	address.hash = '';
	const hash = createHash('sha256')
		.update(JSON.stringify([mapping.items, API_ITEM_FIELDS.map((f) => mapping.fields[f] ?? '')]))
		.digest('hex')
		.slice(0, 12);
	return `${address.href}#${FRAGMENT}${hash}`;
}

/** The address to request: the source URL without the mapping's fragment. */
export function apiRequestUrl(sourceUrl: string): string {
	const address = new URL(sourceUrl);
	address.hash = '';
	return address.href;
}

/** The mapping stored in a source's config, or undefined if it has none (or a broken one). */
export function mappingOf(config: Record<string, unknown>): ApiMapping | undefined {
	const mapping = config.mapping as ApiMapping | undefined;
	if (!mapping || typeof mapping.items !== 'string' || typeof mapping.fields !== 'object') {
		return undefined;
	}
	return mapping;
}

/**
 * Fetches a JSON API source and maps its answer to items. Throws FeedFetchError: `parse` when
 * the answer isn't JSON, `mapping` when the items path finds nothing in it.
 */
export async function fetchJsonApi(
	source: {
		url: string;
		config: Record<string, unknown>;
		etag?: string | null;
		lastModified?: string | null;
	},
	options: FetchFeedOptions = {}
): Promise<FeedResult> {
	const mapping = mappingOf(source.config);
	if (!mapping) throw new FeedFetchError('mapping', 'The source has no field mapping.');
	const requestUrl = apiRequestUrl(source.url);
	const document = await fetchThroughPool(requestUrl, {
		...options,
		etag: source.etag ?? undefined,
		lastModified: source.lastModified ?? undefined,
		maxBytes: MAX_API_BYTES,
		headers: { accept: 'application/json, */*;q=0.1' }
	});
	// A moved API keeps its mapping: the fragment goes along.
	const permanentUrl = document.permanentUrl
		? `${apiRequestUrl(document.permanentUrl)}${new URL(source.url).hash}`
		: undefined;
	if (document.status === 'not_modified') {
		return { status: 'not_modified', finalUrl: document.finalUrl, permanentUrl };
	}
	const parsed = parseApiDocument(document.body, mapping, {
		baseUrl: document.finalUrl,
		fetchedAt: options.now?.() ?? new Date()
	});
	return {
		status: 'ok',
		feed: { format: 'api', title: new URL(requestUrl).host, siteUrl: undefined, ...parsed },
		finalUrl: document.finalUrl,
		permanentUrl,
		etag: document.etag,
		lastModified: document.lastModified
	};
}

/** Maps a JSON document to items. Throws FeedFetchError `parse` or `mapping`. */
export function parseApiDocument(
	body: string,
	mapping: ApiMapping,
	{ baseUrl, fetchedAt }: { baseUrl: string; fetchedAt: Date }
): { items: ReturnType<typeof normalizeEntries>; listed: number } {
	let document: unknown;
	try {
		document = JSON.parse(body.replace(/^\uFEFF/, ''));
	} catch (error) {
		throw new FeedFetchError('parse', 'The API’s answer isn’t JSON', { cause: error });
	}
	const found = queryJsonPath(document, mapping.items);
	if (!found.length) {
		throw new FeedFetchError(
			'mapping',
			`There is nothing at ${mapping.items} in the API’s answer.`
		);
	}
	// A path to the list gives the list; a wildcard path gives its elements.
	const list = found.length === 1 && Array.isArray(found[0]) ? (found[0] as unknown[]) : found;
	const entries = list
		.filter((item) => item !== null && item !== undefined)
		.map((item) => entryOf(item, mapping));
	return { items: normalizeEntries(entries, baseUrl, fetchedAt), listed: list.length };
}

function entryOf(item: unknown, mapping: ApiMapping): RawEntry {
	const read = (field: ApiItemField) => {
		const path = mapping.fields[field];
		return path ? scalar(queryJsonPath(item, path)[0]) : undefined;
	};
	const html = (value: string | undefined) =>
		value === undefined ? undefined : looksLikeHtml(value) ? value : textToHtml(value);
	const title = read('title');
	return {
		guid: read('id'),
		link: read('url'),
		title,
		titleIsHtml: title ? looksLikeHtml(title) : false,
		author: read('author'),
		content: html(read('content')),
		summary: html(read('summary')),
		published: dateText(mapping.fields.date ? queryJsonPath(item, mapping.fields.date)[0] : null),
		image: read('image'),
		media: []
	};
}

/**
 * A field's value as text: strings and numbers as they are; for a list, its first element;
 * for an object, its `name`, `url`, `href` or `value` ({ "author": { "name": "Jane" } }).
 */
function scalar(value: unknown): string | undefined {
	if (typeof value === 'string') return value.trim() || undefined;
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	if (Array.isArray(value)) return scalar(value[0]);
	if (value && typeof value === 'object') {
		const object = value as Record<string, unknown>;
		for (const key of ['name', 'url', 'href', 'value']) {
			const found = scalar(object[key]);
			if (found) return found;
		}
	}
	return undefined;
}

/** Dates as text the feed parser reads; Unix times, in seconds or milliseconds, as ISO 8601. */
function dateText(value: unknown): string | undefined {
	const text = scalar(value);
	if (!text) return undefined;
	if (/^\d{9,13}(\.\d+)?$/.test(text)) {
		const number = Number(text);
		return new Date(number < 1e11 ? number * 1000 : number).toISOString();
	}
	return text;
}
