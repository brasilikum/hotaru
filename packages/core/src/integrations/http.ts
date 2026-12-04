// What the Readwise Reader and MyMind clients share (SI-562): one request with a timeout, and
// the failures sorted into the ones a later try can fix and the ones it can't.

const TIMEOUT_MS = 15_000;

/** Hotaru's User-Agent for services that ask for one (MyMind requires it). */
export const USER_AGENT = 'Hotaru/1.0';

/**
 * unauthorized: the credentials are wrong or revoked; connect again. invalid: the service refused
 * the request. rate_limited, server, network: passing; try again later.
 */
export type IntegrationErrorKind =
	'unauthorized' | 'not_found' | 'rate_limited' | 'server' | 'network' | 'invalid';

export class IntegrationError extends Error {
	readonly kind: IntegrationErrorKind;
	readonly status?: number;
	/** How long the service asks to wait, for rate limits. */
	readonly retryAfterMs?: number;

	constructor(
		kind: IntegrationErrorKind,
		message: string,
		details: { status?: number; retryAfterMs?: number } = {}
	) {
		super(message);
		this.name = 'IntegrationError';
		this.kind = kind;
		this.status = details.status;
		this.retryAfterMs = details.retryAfterMs;
	}

	/** Worth trying again later without changing anything. */
	get transient() {
		return this.kind === 'rate_limited' || this.kind === 'server' || this.kind === 'network';
	}
}

export interface ServiceRequest {
	/** The service's name, for messages: "Readwise", "MyMind". */
	service: string;
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: unknown;
	fetch?: typeof globalThis.fetch;
	/** What the service said went wrong, from its error body. */
	said?: (data: unknown) => string | undefined;
	/** How long a rate limit asks to wait, in milliseconds. Default: Retry-After. */
	retryAfter?: (res: Response) => number | undefined;
}

/** Retry-After in seconds, in milliseconds. */
export function retryAfterHeader(res: Response): number | undefined {
	const seconds = Number(res.headers.get('retry-after'));
	return seconds > 0 ? seconds * 1000 : undefined;
}

/**
 * Sends a request and returns the answer's JSON (null for an empty body) and status. Throws
 * IntegrationError for a failed one.
 */
export async function serviceRequest<T>(
	request: ServiceRequest
): Promise<{ data: T; status: number }> {
	const fetch = request.fetch ?? globalThis.fetch;
	const { service } = request;
	let res: Response;
	try {
		res = await fetch(request.url, {
			method: request.method,
			headers: {
				accept: 'application/json',
				...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
				...request.headers
			},
			body: request.body === undefined ? undefined : JSON.stringify(request.body),
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
	} catch (error) {
		const timedOut = (error as Error)?.name === 'TimeoutError';
		throw new IntegrationError(
			'network',
			timedOut ? `${service} didn’t answer in time.` : `Couldn’t reach ${service}.`
		);
	}

	const text = await res.text().catch(() => '');
	let data: unknown;
	try {
		data = text ? JSON.parse(text) : null;
	} catch {
		data = null;
	}
	if (res.ok) return { data: data as T, status: res.status };

	const status = res.status;
	if (status === 401 || status === 403) {
		throw new IntegrationError(
			'unauthorized',
			`${service} rejected the credentials. Connect again.`,
			{ status }
		);
	}
	if (status === 404) {
		throw new IntegrationError('not_found', `${service} doesn’t have it.`, { status });
	}
	if (status === 429) {
		throw new IntegrationError('rate_limited', `Too many requests to ${service}.`, {
			status,
			retryAfterMs: (request.retryAfter ?? retryAfterHeader)(res)
		});
	}
	if (status >= 500) {
		throw new IntegrationError('server', `${service} had a problem (HTTP ${status}).`, {
			status
		});
	}
	const said = request.said?.(data);
	throw new IntegrationError(
		'invalid',
		said ? `${service} refused it: ${said}` : `${service} refused it (HTTP ${status}).`,
		{ status }
	);
}
