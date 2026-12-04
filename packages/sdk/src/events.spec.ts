import { describe, expect, it, vi } from 'vitest';
import { createClient } from './client.ts';
import { createSseParser, type ServerSentEvent } from './events.ts';

describe('createSseParser', () => {
	it('parses events split across chunks, skipping comments', () => {
		const events: ServerSentEvent[] = [];
		const parser = createSseParser((e) => events.push(e));
		parser.push('retry: 5000\n: connected\n\nevent: ite');
		parser.push('ms\ndata: {"count":2}\n\n');
		parser.push('data: a\r\ndata: b\r\n\r\n');
		expect(events).toEqual([
			{ event: 'items', data: '{"count":2}', id: undefined },
			{ event: 'message', data: 'a\nb', id: undefined }
		]);
		expect(parser.retry).toBe(5000);
	});
});

/** A response whose body is the given chunks, then closes. */
const streamOf = (chunks: string[]) =>
	new Response(
		new ReadableStream({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
				controller.close();
			}
		}),
		{ headers: { 'content-type': 'text/event-stream' } }
	);

describe('client.events', () => {
	it('sends the token, validates events and reconnects after the stream ends', async () => {
		const calls: RequestInit[] = [];
		const controller = new AbortController();
		const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
			calls.push(init!);
			if (calls.length === 1) {
				return streamOf([
					'retry: 1\n\n',
					'event: items\ndata: {"count":3}\n\n',
					'event: items\ndata: {"count":"x"}\n\n',
					'event: other\ndata: {}\n\n'
				]);
			}
			controller.abort();
			return streamOf([]);
		}) as unknown as typeof globalThis.fetch;

		const counts: number[] = [];
		const onOpen = vi.fn();
		await createClient({ baseUrl: 'http://x', token: 'hotaru_t', fetch }).events({
			on: { items: (e) => counts.push(e.count) },
			onOpen,
			signal: controller.signal
		});

		expect(counts).toEqual([3]);
		expect(calls).toHaveLength(2);
		expect(onOpen).toHaveBeenCalledTimes(2);
		expect((calls[0]!.headers as Record<string, string>).authorization).toBe('Bearer hotaru_t');
		expect((calls[0]!.headers as Record<string, string>).accept).toBe('text/event-stream');
	});

	it('reports a failed connection and tries again', async () => {
		const controller = new AbortController();
		let attempt = 0;
		const fetch = (async () => {
			attempt += 1;
			if (attempt === 1) return new Response(null, { status: 502 });
			controller.abort();
			return streamOf([]);
		}) as unknown as typeof globalThis.fetch;
		const onError = vi.fn();
		vi.useFakeTimers();
		const done = createClient({ baseUrl: 'http://x', fetch }).chatEvents({
			on: {},
			onError,
			signal: controller.signal
		});
		await vi.runAllTimersAsync();
		await done;
		vi.useRealTimers();
		expect(onError).toHaveBeenCalledOnce();
		expect(attempt).toBe(2);
	});

	it('gives up when the server refuses the login or token', async () => {
		let attempts = 0;
		const fetch = (async () => {
			attempts += 1;
			return new Response(null, { status: 401 });
		}) as unknown as typeof globalThis.fetch;
		const onError = vi.fn();
		await createClient({ baseUrl: 'http://x', fetch }).events({ on: {}, onError });
		expect(attempts).toBe(1);
		expect(onError.mock.calls[0]?.[0]).toMatchObject({ status: 401 });
	});
});
