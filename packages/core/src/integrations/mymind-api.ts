// The calls Hotaru makes to the MyMind API (SI-562): listing spaces (which checks the access key
// too) and saving an object from a URL. Every request carries a fresh JWT, signed with the access
// key's secret and bound to the request's method and path.
// API: https://access.mymind.com/api
import { createHmac } from 'node:crypto';
import { serviceRequest, USER_AGENT } from './http.ts';

export const MYMIND_API_URL = 'https://api.mymind.com';

export interface MymindApiOptions {
	/**
	 * The API's base URL. Default: MYMIND_API_URL, or the environment variable of that name
	 * (tests point it at a local fake).
	 */
	baseUrl?: string;
	fetch?: typeof globalThis.fetch;
	now?: () => Date;
}

/** An access key from MyMind's extensions page: its id and its base64 secret. */
export interface MymindKey {
	keyId: string;
	secret: string;
}

export interface MymindSpace {
	id: string;
	name: string;
}

export interface MymindObject {
	url: string;
	title?: string | null;
	tags: string[];
	spaceId?: string | null;
}

const baseUrl = (options: MymindApiOptions) =>
	(options.baseUrl ?? process.env.MYMIND_API_URL ?? MYMIND_API_URL).replace(/\/+$/, '');

const base64url = (data: Buffer | string) => Buffer.from(data).toString('base64url');

/**
 * A JWT for one request: HS256, the key's id as `kid`, the method and path as claims, valid for
 * five minutes. The HMAC key is the secret's bytes, base64-decoded (as MyMind's own clients do).
 */
export function mymindToken(key: MymindKey, method: string, path: string, now = new Date()) {
	const iat = Math.floor(now.getTime() / 1000);
	const header = base64url(JSON.stringify({ alg: 'HS256', kid: key.keyId }));
	const payload = base64url(
		JSON.stringify({ method: method.toUpperCase(), path, iat, exp: iat + 300 })
	);
	const signature = createHmac('sha256', Buffer.from(key.secret, 'base64'))
		.update(`${header}.${payload}`)
		.digest('base64url');
	return `${header}.${payload}.${signature}`;
}

/**
 * MyMind's rate limits are credits in windows: the RateLimit header lists each policy's
 * remaining credits (r) and seconds until it resets (t). Wait for the longest exhausted one.
 */
function mymindRetryAfter(res: Response): number | undefined {
	const header = res.headers.get('ratelimit');
	if (!header) return undefined;
	let wait = 0;
	for (const policy of header.split(',')) {
		const r = /;\s*r=(\d+)/.exec(policy);
		const t = /;\s*t=(\d+)/.exec(policy);
		if (r && t && Number(r[1]) === 0) wait = Math.max(wait, Number(t[1]));
	}
	return wait > 0 ? wait * 1000 : undefined;
}

const said = (data: unknown) => {
	if (!data || typeof data !== 'object') return undefined;
	const { detail } = data as { detail?: unknown };
	return typeof detail === 'string' ? detail : undefined;
};

const request = <T>(
	key: MymindKey,
	method: string,
	path: string,
	options: MymindApiOptions,
	body?: unknown
) =>
	serviceRequest<T>({
		service: 'MyMind',
		url: `${baseUrl(options)}${path}`,
		method,
		headers: {
			authorization: `Bearer ${mymindToken(key, method, path, options.now?.())}`,
			'user-agent': USER_AGENT
		},
		body,
		fetch: options.fetch,
		said,
		retryAfter: mymindRetryAfter
	});

/** The user's spaces, by name. Fails with "unauthorized" for a wrong key: the cheap key check. */
export async function mymindSpaces(
	key: MymindKey,
	options: MymindApiOptions = {}
): Promise<MymindSpace[]> {
	const { data } = await request<{ id: string; name: string }[]>(key, 'GET', '/spaces', options);
	return (Array.isArray(data) ? data : [])
		.map((space) => ({ id: String(space.id), name: String(space.name ?? '') }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Saves a URL to MyMind, which fetches and files it. A URL MyMind already has answers 200 with
 * the existing object, so a second try never makes a second one. Returns the object's id.
 */
export async function saveToMymind(
	key: MymindKey,
	object: MymindObject,
	options: MymindApiOptions = {}
): Promise<{ id: string; created: boolean }> {
	const { data, status } = await request<{ id?: string }>(key, 'POST', '/objects', options, {
		url: object.url,
		...(object.title ? { title: object.title } : {}),
		...(object.tags.length ? { tags: object.tags.map((name) => ({ name })) } : {}),
		...(object.spaceId ? { spaces: [{ id: object.spaceId }] } : {})
	});
	return { id: String(data?.id ?? ''), created: status === 201 };
}
