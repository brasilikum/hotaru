/**
 * Server-sent events over fetch (SI-558), so a client with a token can follow them too: the
 * browser's EventSource can't send an Authorization header. Reconnects like EventSource does,
 * after the server's `retry:` delay.
 */
import type { z } from 'zod';

export interface ServerSentEvent {
	event: string;
	data: string;
	id?: string;
}

/**
 * Turns chunks of an event stream into events. Feed it text as it arrives; it keeps a partial
 * line or event until the rest comes. `retry` is the server's reconnect delay, when it sent one.
 */
export function createSseParser(onEvent: (event: ServerSentEvent) => void) {
	let buffer = '';
	let event = '';
	let data: string[] = [];
	let id: string | undefined;
	const state = { retry: undefined as number | undefined };

	function line(text: string) {
		if (text === '') {
			if (data.length) onEvent({ event: event || 'message', data: data.join('\n'), id });
			event = '';
			data = [];
			return;
		}
		if (text.startsWith(':')) return;
		const colon = text.indexOf(':');
		const field = colon === -1 ? text : text.slice(0, colon);
		let value = colon === -1 ? '' : text.slice(colon + 1);
		if (value.startsWith(' ')) value = value.slice(1);
		if (field === 'event') event = value;
		else if (field === 'data') data.push(value);
		else if (field === 'id') id = value;
		else if (field === 'retry' && /^\d+$/.test(value)) state.retry = Number(value);
	}

	return {
		get retry() {
			return state.retry;
		},
		push(chunk: string) {
			buffer += chunk;
			const lines = buffer.split(/\r\n|\r|\n/);
			buffer = lines.pop() ?? '';
			for (const text of lines) line(text);
		}
	};
}

export interface EventStreamOptions<E extends Record<string, z.ZodType>> {
	/** Called with each event the server sends, validated against its schema. */
	on: { [K in keyof E]?: (data: z.infer<E[K]>) => void };
	/** Called on every (re)connect: events may have been missed while the stream was down. */
	onOpen?: () => void;
	/** Called when the stream fails, before the next attempt. */
	onError?: (error: unknown) => void;
	/** Stops the stream for good. */
	signal?: AbortSignal;
}

export interface EventStreamRequest {
	url: string;
	headers: Record<string, string>;
	fetch: typeof globalThis.fetch;
}

const DEFAULT_RETRY_MS = 5_000;

/**
 * Follows an event stream until `signal` aborts, reconnecting after a failure or when the server
 * closes it. A 401 or 403 stops it for good, after `onError`. Resolves when it stops. Events of
 * unknown names and invalid data are skipped.
 */
export async function followEvents<E extends Record<string, z.ZodType>>(
	request: EventStreamRequest,
	schemas: E,
	options: EventStreamOptions<E>
): Promise<void> {
	const { signal } = options;
	let retry = DEFAULT_RETRY_MS;
	while (!signal?.aborted) {
		try {
			const res = await request.fetch(request.url, {
				headers: { ...request.headers, accept: 'text/event-stream' },
				signal
			});
			if (res.status === 401 || res.status === 403) {
				// Logged out, or the token is wrong or may not: trying again won't help. EventSource
				// gives up the same way.
				options.onError?.(eventStreamError(res.status));
				return;
			}
			if (!res.ok || !res.body) throw eventStreamError(res.status);
			options.onOpen?.();
			const parser = createSseParser(({ event, data }) => {
				const schema = schemas[event];
				const handler = options.on[event] as ((data: unknown) => void) | undefined;
				if (!schema || !handler) return;
				let value: unknown;
				try {
					value = JSON.parse(data);
				} catch {
					return;
				}
				const parsed = schema.safeParse(value);
				if (parsed.success) handler(parsed.data);
			});
			const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				parser.push(value);
			}
			retry = parser.retry ?? retry;
		} catch (error) {
			if (signal?.aborted) return;
			options.onError?.(error);
		}
		await wait(retry, signal);
	}
}

/** An error with the HTTP status, as onError gets it for a refused connection. */
const eventStreamError = (status: number) =>
	Object.assign(new Error(`Event stream answered HTTP ${status}`), { status });

function wait(ms: number, signal?: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal?.aborted) return resolve();
		const timer = setTimeout(done, ms);
		signal?.addEventListener('abort', done, { once: true });
		function done() {
			clearTimeout(timer);
			signal?.removeEventListener('abort', done);
			resolve();
		}
	});
}
