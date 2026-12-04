// Downloading a feed: conditional GET, manual redirects, size and time limits, charsets,
// and no requests to private addresses.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch, ProxyAgent, Socks5ProxyAgent, type Dispatcher } from 'undici';

export const USER_AGENT = 'Mozilla/5.0 (compatible; Hotaru/1.0; feed reader)';
const ACCEPT =
	'application/rss+xml, application/atom+xml, application/feed+json, application/rdf+xml;q=0.9, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, */*;q=0.5';

export const FETCH_TIMEOUT_MS = 20_000;
/** Large podcast feeds with years of episodes reach a few MB; nothing legitimate is near this. */
export const MAX_FEED_BYTES = 15 * 1024 * 1024;
const MAX_REDIRECTS = 5;

/**
 * `mapping`: a JSON API answered, but its field mapping picks no items out of it (SI-557), or a
 * web page's recipe finds nothing on it (SI-556). Its message is about the user's own mapping or
 * recipe and safe to show. `not_page`: a web page source's address answers with something else.
 */
export type FetchErrorKind =
	| 'timeout'
	| 'dns'
	| 'network'
	| 'tls'
	| 'blocked'
	| 'http'
	| 'too_large'
	| 'not_feed'
	| 'not_page'
	| 'parse'
	| 'mapping';

/** A fetch that failed, with what went wrong in a form the scheduler can act on. */
export class FeedFetchError extends Error {
	readonly kind: FetchErrorKind;
	readonly httpStatus: number | undefined;
	/** From a Retry-After header (429, 503), in milliseconds. */
	readonly retryAfterMs: number | undefined;

	constructor(
		kind: FetchErrorKind,
		message: string,
		options: { httpStatus?: number; retryAfterMs?: number; cause?: unknown } = {}
	) {
		super(message, { cause: options.cause });
		this.name = 'FeedFetchError';
		this.kind = kind;
		this.httpStatus = options.httpStatus;
		this.retryAfterMs = options.retryAfterMs;
	}
}

export interface Validators {
	etag?: string | null;
	lastModified?: string | null;
}

export type FetchedDocument =
	| { status: 'not_modified'; finalUrl: string; permanentUrl?: string }
	| {
			status: 'ok';
			body: string;
			/** The body as received, e.g. for an image. */
			bytes: Uint8Array;
			contentType: string;
			finalUrl: string;
			/** Set when every redirect on the way was permanent (301, 308): the feed has moved. */
			permanentUrl?: string;
			etag?: string;
			lastModified?: string;
	  };

export interface FetchDocumentOptions extends Validators {
	signal?: AbortSignal;
	timeoutMs?: number;
	maxBytes?: number;
	/** The undici dispatcher. Default: one that refuses private and loopback addresses. */
	dispatcher?: Dispatcher;
	/** Extra request headers, e.g. a consent cookie or another Accept. */
	headers?: Record<string, string>;
	/** Keep the first maxBytes instead of failing, e.g. the head of a long page. */
	truncate?: boolean;
}

// Addresses a feed URL must never reach: this machine, the private network, the cloud
// metadata service. Users can add any URL, so without this a feed could read internal services.
const blocked = new BlockList();
for (const [network, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['224.0.0.0', 4],
	['240.0.0.0', 4]
] as const)
	blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
	['fc00::', 7], // unique local
	['fe80::', 10], // link-local
	['ff00::', 8], // multicast
	['100::', 64], // discard
	['2001::', 32], // Teredo: tunnels to an IPv4 address
	['2001:db8::', 32], // documentation
	['64:ff9b:1::', 48] // local-use NAT64
] as const)
	blocked.addSubnet(network, prefix, 'ipv6');

/** The 16 bytes of an IPv6 address, including a trailing dotted IPv4 part. */
function ipv6Bytes(address: string): number[] {
	let text = address.toLowerCase().replace(/%.*$/, '');
	const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (dotted) {
		const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
		text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const [head = '', tail] = text.split('::');
	const left = head ? head.split(':') : [];
	const right = tail ? tail.split(':') : [];
	const groups = [
		...left,
		...Array<string>(tail === undefined ? 0 : 8 - left.length - right.length).fill('0'),
		...right
	];
	return groups.flatMap((group) => {
		const value = parseInt(group, 16);
		return [value >> 8, value & 0xff];
	});
}

/** The IPv4 address an IPv6 address carries, for the forms a router may translate to IPv4. */
function embeddedIpv4(bytes: number[]): string | undefined {
	const v4 = (offset: number) => bytes.slice(offset, offset + 4).join('.');
	const zero = (from: number, to: number) => bytes.slice(from, to).every((b) => b === 0);
	// ::a.b.c.d (IPv4-compatible, also :: and ::1) and ::ffff:a.b.c.d (IPv4-mapped).
	if (zero(0, 10) && (zero(10, 12) || (bytes[10] === 0xff && bytes[11] === 0xff))) return v4(12);
	// 64:ff9b::a.b.c.d (NAT64).
	if (bytes[0] === 0 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zero(4, 12))
		return v4(12);
	// 2002:aabb:ccdd::/48 (6to4).
	if (bytes[0] === 0x20 && bytes[1] === 0x02) return v4(2);
	return undefined;
}

/**
 * True for loopback, private, link-local, CGNAT, multicast and other non-public addresses,
 * including IPv6 forms that carry or tunnel to such an IPv4 address (mapped, NAT64, 6to4, Teredo).
 */
export function isPrivateAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 4) return blocked.check(address, 'ipv4');
	if (family !== 6) return false;
	const ipv4 = embeddedIpv4(ipv6Bytes(address));
	if (ipv4 !== undefined) return blocked.check(ipv4, 'ipv4');
	return blocked.check(address, 'ipv6');
}

class BlockedAddressError extends Error {
	readonly code = 'HOTARU_BLOCKED_ADDRESS';
}

type LookupCallback = (
	error: NodeJS.ErrnoException | null,
	address: string | LookupAddress[],
	family?: number
) => void;

/** dns.lookup that fails for private addresses. Runs for every connection, so DNS rebinding can't slip past. */
function publicLookup(hostname: string, options: object, callback: LookupCallback) {
	dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
		if (error) return callback(error, []);
		const list = addresses as LookupAddress[];
		const bad = list.find((a) => isPrivateAddress(a.address));
		if (bad) {
			return callback(
				new BlockedAddressError(`${hostname} resolves to a private address (${bad.address})`),
				[]
			);
		}
		if ((options as { all?: boolean }).all) return callback(null, list);
		const first = list[0];
		if (!first) return callback(new Error(`No address for ${hostname}`), []);
		callback(null, first.address, first.family);
	});
}

let defaultDispatcher: Agent | undefined;
/**
 * The undici dispatcher that refuses private and loopback addresses, checked at every
 * connection. Also used for the requests of the screenshot browser (SI-543).
 */
export function publicDispatcher(): Dispatcher {
	defaultDispatcher ??= new Agent({
		connect: { lookup: publicLookup as never, timeout: 10_000 },
		keepAliveTimeout: 10_000,
		connections: 4
	});
	return defaultDispatcher;
}

let youtubeProxy: { url: string; agent: Dispatcher } | undefined;

export const YOUTUBE_PROXY_URL_ERROR =
	'YOUTUBE_PROXY_URL isn’t an http://, https:// or socks5:// address.';

/**
 * The dispatcher for requests to YouTube: through the proxy in YOUTUBE_PROXY_URL, when set.
 * YouTube asks many servers in data centers to sign in; a proxy that leaves the internet
 * somewhere else (a home connection, a residential proxy) gets around that. HTTP(S) proxies,
 * and SOCKS5 (experimental in undici). Undefined without one. Throws on any other address.
 * docs/youtube.md
 */
export function youtubeDispatcher(): Dispatcher | undefined {
	const url = process.env.YOUTUBE_PROXY_URL?.trim();
	if (!url) return undefined;
	if (youtubeProxy?.url !== url) {
		const agent = proxyAgent(url);
		void youtubeProxy?.agent.close();
		youtubeProxy = { url, agent };
	}
	return youtubeProxy.agent;
}

function proxyAgent(url: string): Dispatcher {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error(YOUTUBE_PROXY_URL_ERROR);
	}
	if (!parsed.hostname) throw new Error(YOUTUBE_PROXY_URL_ERROR);
	if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return new ProxyAgent(url);
	if (parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:') {
		// undici only knows `socks5:`, and it lets the proxy look up the name either way.
		return new Socks5ProxyAgent(url.replace(/^socks5h:/i, 'socks5:'));
	}
	throw new Error(YOUTUBE_PROXY_URL_ERROR);
}

/** YOUTUBE_PROXY_URL for the log: scheme, host and port, never the user name or password. */
export function youtubeProxyLabel(): string | undefined {
	const url = process.env.YOUTUBE_PROXY_URL?.trim();
	if (!url) return undefined;
	try {
		const { protocol, host } = new URL(url);
		return `${protocol}//${host}`;
	} catch {
		return 'an invalid address';
	}
}

/** An undici dispatcher without the private-address check. For tests against a local server. */
export function unrestrictedDispatcher(): Dispatcher {
	return new Agent({ keepAliveTimeout: 1_000 });
}

function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
	if (!header) return undefined;
	const seconds = Number(header);
	if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
	const date = Date.parse(header);
	return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

function classify(error: unknown, url: string): FeedFetchError {
	if (error instanceof FeedFetchError) return error;
	const chain: unknown[] = [];
	for (let e: unknown = error; e && chain.length < 5; e = (e as { cause?: unknown }).cause) {
		chain.push(e);
	}
	const codes = chain.map((e) => String((e as { code?: unknown }).code ?? ''));
	const names = chain.map((e) => String((e as { name?: unknown }).name ?? ''));
	const message = chain.map((e) => String((e as { message?: unknown }).message ?? '')).join(': ');
	const host = new URL(url).host;

	if (codes.includes('HOTARU_BLOCKED_ADDRESS')) {
		return new FeedFetchError('blocked', String((chain.at(-1) as Error).message), {
			cause: error
		});
	}
	if (
		names.includes('TimeoutError') ||
		codes.some((c) => c === 'UND_ERR_CONNECT_TIMEOUT' || c === 'UND_ERR_HEADERS_TIMEOUT')
	) {
		return new FeedFetchError('timeout', `${host} did not answer in time`, { cause: error });
	}
	if (codes.some((c) => c === 'ENOTFOUND' || c === 'EAI_AGAIN' || c === 'EAI_NODATA')) {
		return new FeedFetchError('dns', `${host} does not resolve`, { cause: error });
	}
	if (
		codes.some((c) => /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(c)) ||
		/certificate|ssl|tls/i.test(message)
	) {
		return new FeedFetchError('tls', `TLS error at ${host}: ${message}`, { cause: error });
	}
	return new FeedFetchError('network', `Network error at ${host}: ${message || 'unknown'}`, {
		cause: error
	});
}

/** The charset from Content-Type, a BOM, or the XML declaration. UTF-8 when none is given. */
export function detectCharset(bytes: Uint8Array, contentType: string): string {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
	const header = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
	// The XML declaration describes the bytes; a server's default charset often doesn't.
	const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
	const declared = /^\s*<\?xml[^>]*encoding\s*=\s*["']([\w-]+)["']/i.exec(head)?.[1];
	return normalizeCharset(declared ?? header) ?? 'utf-8';
}

function normalizeCharset(label: string | undefined): string | undefined {
	if (!label) return undefined;
	try {
		return new TextDecoder(label).encoding;
	} catch {
		return undefined;
	}
}

async function readLimited(
	body: AsyncIterable<Uint8Array> | null,
	maxBytes: number,
	url: string,
	truncate = false
): Promise<Uint8Array> {
	if (!body) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body) {
		if (truncate && size + chunk.byteLength > maxBytes) {
			chunks.push(chunk.subarray(0, maxBytes - size));
			size = maxBytes;
			// Leaving the loop cancels the rest of the body.
			break;
		}
		size += chunk.byteLength;
		if (size > maxBytes) {
			throw new FeedFetchError(
				'too_large',
				`${new URL(url).host} sent more than ${Math.round(maxBytes / 1024 / 1024)} MB`
			);
		}
		chunks.push(chunk);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

/**
 * GETs a feed URL. Sends the stored ETag / Last-Modified, so an unchanged feed costs a 304.
 * Follows up to five redirects and reports a permanent move. Throws FeedFetchError.
 */
export async function fetchDocument(
	url: string,
	options: FetchDocumentOptions = {}
): Promise<FetchedDocument> {
	const timeout = AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
	const dispatcher = options.dispatcher ?? publicDispatcher();
	const headers: Record<string, string> = {
		'user-agent': USER_AGENT,
		accept: ACCEPT,
		...options.headers
	};
	if (options.etag) headers['if-none-match'] = options.etag;
	if (options.lastModified) headers['if-modified-since'] = options.lastModified;

	let current = url;
	let permanent = true;
	try {
		for (let hop = 0; ; hop++) {
			const { protocol, hostname } = new URL(current);
			if (protocol !== 'http:' && protocol !== 'https:') {
				throw new FeedFetchError('http', `Unsupported URL scheme ${protocol}`);
			}
			// IP literals never go through the DNS lookup, so check them here.
			const literal = hostname.replace(/^\[|\]$/g, '');
			if (!options.dispatcher && isPrivateAddress(literal)) {
				throw new FeedFetchError('blocked', `${hostname} is a private address`);
			}
			const response = await fetch(current, { headers, signal, dispatcher, redirect: 'manual' });
			const movedTo = permanent && current !== url ? current : undefined;

			if (response.status >= 300 && response.status < 400 && response.status !== 304) {
				await response.body?.cancel();
				const location = response.headers.get('location');
				if (!location) {
					throw new FeedFetchError('http', `HTTP ${response.status} without a Location`, {
						httpStatus: response.status
					});
				}
				if (hop >= MAX_REDIRECTS) {
					throw new FeedFetchError('http', `More than ${MAX_REDIRECTS} redirects`, {
						httpStatus: response.status
					});
				}
				if (response.status !== 301 && response.status !== 308) permanent = false;
				current = new URL(location, current).href;
				continue;
			}

			if (response.status === 304) {
				await response.body?.cancel();
				return { status: 'not_modified', finalUrl: current, permanentUrl: movedTo };
			}

			if (!response.ok) {
				await response.body?.cancel();
				throw new FeedFetchError(
					'http',
					`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
					{
						httpStatus: response.status,
						retryAfterMs: retryAfterMs(response.headers.get('retry-after'))
					}
				);
			}

			const contentType = response.headers.get('content-type') ?? '';
			const bytes = await readLimited(
				response.body,
				options.maxBytes ?? MAX_FEED_BYTES,
				current,
				options.truncate
			);
			const body = new TextDecoder(detectCharset(bytes, contentType)).decode(bytes);
			return {
				status: 'ok',
				body,
				bytes,
				contentType,
				finalUrl: current,
				permanentUrl: movedTo,
				etag: response.headers.get('etag') ?? undefined,
				lastModified: response.headers.get('last-modified') ?? undefined
			};
		}
	} catch (error) {
		if (options.signal?.aborted && !timeout.aborted) throw error;
		throw classify(error, current);
	}
}
