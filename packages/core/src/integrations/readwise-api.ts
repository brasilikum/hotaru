// The two calls Hotaru makes to the Readwise Reader API (SI-562): checking a token, and saving a
// document. API: https://readwise.io/reader_api
import type { ReadwiseLocation } from '../db/schema.ts';
import { serviceRequest } from './http.ts';

export const READWISE_API_URL = 'https://readwise.io/api';

export interface ReadwiseApiOptions {
	/**
	 * The API's base URL. Default: READWISE_API_URL, or the environment variable of that name
	 * (tests point it at a local fake).
	 */
	baseUrl?: string;
	fetch?: typeof globalThis.fetch;
}

/** What Reader files a document as. Hotaru sends article or video. */
export type ReadwiseCategory = 'article' | 'video';

export interface ReadwiseDocument {
	url: string;
	title: string;
	author?: string | null;
	/** Shown in Reader under the title. */
	summary?: string | null;
	imageUrl?: string | null;
	publishedAt?: Date | null;
	category: ReadwiseCategory;
	location: ReadwiseLocation;
	tags: string[];
}

const baseUrl = (options: ReadwiseApiOptions) =>
	(options.baseUrl ?? process.env.READWISE_API_URL ?? READWISE_API_URL).replace(/\/+$/, '');

const said = (data: unknown) => {
	if (!data || typeof data !== 'object') return undefined;
	const record = data as Record<string, unknown>;
	if (typeof record.detail === 'string') return record.detail;
	const first = Object.entries(record)[0];
	if (!first) return undefined;
	const [field, value] = first;
	return `${field}: ${Array.isArray(value) ? value.join(' ') : String(value)}`;
};

const request = <T>(
	token: string,
	method: string,
	path: string,
	options: ReadwiseApiOptions,
	body?: unknown
) =>
	serviceRequest<T>({
		service: 'Readwise',
		url: `${baseUrl(options)}${path}`,
		method,
		headers: { authorization: `Token ${token}` },
		body,
		fetch: options.fetch,
		said
	});

/** Checks the token: Readwise answers 204 for a good one. Fails with "unauthorized" otherwise. */
export async function readwiseCheckToken(
	token: string,
	options: ReadwiseApiOptions = {}
): Promise<void> {
	await request(token, 'GET', '/v2/auth/', options);
}

/**
 * Saves a document to Reader. Reader fetches the page itself. Saving a URL it has already
 * answers 200 with the same document, so a second try never makes a second one. Returns the
 * document's id and its Reader URL.
 */
export async function saveToReadwiseReader(
	token: string,
	document: ReadwiseDocument,
	options: ReadwiseApiOptions = {}
): Promise<{ id: string; url: string | null; created: boolean }> {
	const { data, status } = await request<{ id?: string; url?: string }>(
		token,
		'POST',
		'/v3/save/',
		options,
		{
			url: document.url,
			title: document.title,
			...(document.author ? { author: document.author } : {}),
			...(document.summary ? { summary: document.summary.slice(0, 2000) } : {}),
			...(document.imageUrl ? { image_url: document.imageUrl } : {}),
			...(document.publishedAt ? { published_date: document.publishedAt.toISOString() } : {}),
			category: document.category,
			location: document.location,
			tags: document.tags,
			saved_using: 'Hotaru'
		}
	);
	return { id: String(data?.id ?? ''), url: data?.url ?? null, created: status === 201 };
}
