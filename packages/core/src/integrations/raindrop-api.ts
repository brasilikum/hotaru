// The few calls Hotaru makes to the Raindrop.io REST API (SI-531): who the token belongs to, the
// collections and tags to choose from, and creating or updating a bookmark.
// API: https://developer.raindrop.io

export const RAINDROP_API_URL = 'https://api.raindrop.io/rest/v1';

/** Raindrop's own collection for bookmarks without one. */
export const UNSORTED_COLLECTION_ID = -1;

const TIMEOUT_MS = 15_000;

export interface RaindropApiOptions {
	/**
	 * The API's base URL. Default: RAINDROP_API_URL, or the environment variable of that name
	 * (tests point it at a local fake).
	 */
	baseUrl?: string;
	fetch?: typeof globalThis.fetch;
}

/**
 * unauthorized: the token is wrong or revoked; connect again. not_found: the bookmark is gone.
 * rate_limited, server, network: passing; try again later. invalid: Raindrop refused the request.
 */
export type RaindropErrorKind =
	'unauthorized' | 'not_found' | 'rate_limited' | 'server' | 'network' | 'invalid';

export class RaindropError extends Error {
	readonly kind: RaindropErrorKind;
	readonly status?: number;
	/** How long Raindrop asks to wait, for rate limits. */
	readonly retryAfterMs?: number;

	constructor(
		kind: RaindropErrorKind,
		message: string,
		details: { status?: number; retryAfterMs?: number } = {}
	) {
		super(message);
		this.name = 'RaindropError';
		this.kind = kind;
		this.status = details.status;
		this.retryAfterMs = details.retryAfterMs;
	}

	/** Worth trying again later without changing anything. */
	get transient() {
		return this.kind === 'rate_limited' || this.kind === 'server' || this.kind === 'network';
	}
}

export interface RaindropCollection {
	id: number;
	title: string;
	/** Null for root collections. */
	parentId: number | null;
	count: number;
}

export interface RaindropTag {
	name: string;
	count: number;
}

/** What Raindrop shows a bookmark as. Hotaru sends link, article or video. */
export type RaindropType = 'link' | 'article' | 'image' | 'video' | 'document' | 'audio';

export interface RaindropBookmark {
	link: string;
	title: string;
	/** Raindrop's default, without it, is `link`. */
	type?: RaindropType;
	excerpt?: string | null;
	cover?: string | null;
	tags: string[];
	collectionId: number;
}

const baseUrl = (options: RaindropApiOptions) =>
	(options.baseUrl ?? process.env.RAINDROP_API_URL ?? RAINDROP_API_URL).replace(/\/+$/, '');

async function call<T>(
	token: string,
	method: string,
	path: string,
	options: RaindropApiOptions,
	body?: unknown
): Promise<T> {
	const fetch = options.fetch ?? globalThis.fetch;
	let res: Response;
	try {
		res = await fetch(`${baseUrl(options)}${path}`, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				accept: 'application/json',
				...(body === undefined ? {} : { 'content-type': 'application/json' })
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
	} catch (error) {
		const timedOut = (error as Error)?.name === 'TimeoutError';
		throw new RaindropError(
			'network',
			timedOut ? 'Raindrop didn’t answer in time.' : 'Couldn’t reach Raindrop.'
		);
	}

	const data = (await res.json().catch(() => null)) as
		(T & { result?: boolean; errorMessage?: string; error?: string }) | null;
	if (res.ok && data && data.result !== false) return data;

	const said = data?.errorMessage || data?.error;
	const status = res.status;
	if (status === 401 || status === 403) {
		throw new RaindropError('unauthorized', 'Raindrop rejected the token. Connect again.', {
			status
		});
	}
	if (status === 404) throw new RaindropError('not_found', 'Raindrop doesn’t have it.', { status });
	if (status === 429) {
		throw new RaindropError('rate_limited', 'Too many requests to Raindrop.', {
			status,
			retryAfterMs: retryAfter(res)
		});
	}
	if (status >= 500) {
		throw new RaindropError('server', `Raindrop had a problem (HTTP ${status}).`, { status });
	}
	throw new RaindropError(
		'invalid',
		said ? `Raindrop refused it: ${said}` : `Raindrop refused it (HTTP ${status}).`,
		{ status }
	);
}

/** Retry-After (seconds), else X-RateLimit-Reset (epoch seconds), in milliseconds from now. */
function retryAfter(res: Response): number | undefined {
	const seconds = Number(res.headers.get('retry-after'));
	if (seconds > 0) return seconds * 1000;
	const reset = Number(res.headers.get('x-ratelimit-reset'));
	if (reset > 0) return Math.max(0, reset * 1000 - Date.now());
	return undefined;
}

/** The Raindrop user behind the token. Fails with "unauthorized" for a wrong one. */
export async function raindropUser(token: string, options: RaindropApiOptions = {}) {
	const { user } = await call<{ user: { _id: number; fullName?: string; email?: string } }>(
		token,
		'GET',
		'/user',
		options
	);
	return { id: user._id, name: user.fullName || user.email || `Raindrop user ${user._id}` };
}

/** Every collection, root and nested, plus Unsorted first. */
export async function raindropCollections(
	token: string,
	options: RaindropApiOptions = {}
): Promise<RaindropCollection[]> {
	type Raw = { _id: number; title: string; count?: number; parent?: { $id: number } | null };
	const [root, children] = await Promise.all([
		call<{ items: Raw[] }>(token, 'GET', '/collections', options),
		call<{ items: Raw[] }>(token, 'GET', '/collections/childrens', options)
	]);
	const collections = [...root.items, ...children.items].map((c) => ({
		id: c._id,
		title: c.title,
		parentId: c.parent?.$id ?? null,
		count: c.count ?? 0
	}));
	return [
		{ id: UNSORTED_COLLECTION_ID, title: 'Unsorted', parentId: null, count: 0 },
		...collections
	];
}

/** The user's tags, most used first. */
export async function raindropTags(
	token: string,
	options: RaindropApiOptions = {}
): Promise<RaindropTag[]> {
	const { items } = await call<{ items: { _id: string; count?: number }[] }>(
		token,
		'GET',
		'/tags',
		options
	);
	return items
		.map((t) => ({ name: t._id, count: t.count ?? 0 }))
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function bookmarkBody(bookmark: RaindropBookmark) {
	return {
		link: bookmark.link,
		title: bookmark.title,
		...(bookmark.type ? { type: bookmark.type } : {}),
		...(bookmark.excerpt ? { excerpt: bookmark.excerpt.slice(0, 10_000) } : {}),
		...(bookmark.cover ? { cover: bookmark.cover } : {}),
		tags: bookmark.tags,
		collection: { $id: bookmark.collectionId },
		// Without an image of its own, Raindrop fetches the page's (in the background).
		...(bookmark.cover ? {} : { pleaseParse: {} })
	};
}

/** Creates a bookmark. Returns its Raindrop id. */
export async function createRaindrop(
	token: string,
	bookmark: RaindropBookmark,
	options: RaindropApiOptions = {}
): Promise<string> {
	const { item } = await call<{ item: { _id: number } }>(
		token,
		'POST',
		'/raindrop',
		options,
		bookmarkBody(bookmark)
	);
	return String(item._id);
}

/** Updates a bookmark: its collection, tags, title… Fails with "not_found" when it was deleted. */
export async function updateRaindrop(
	token: string,
	id: string,
	bookmark: RaindropBookmark,
	options: RaindropApiOptions = {}
): Promise<string> {
	const { item } = await call<{ item: { _id: number } }>(
		token,
		'PUT',
		`/raindrop/${encodeURIComponent(id)}`,
		options,
		bookmarkBody(bookmark)
	);
	return String(item._id);
}
