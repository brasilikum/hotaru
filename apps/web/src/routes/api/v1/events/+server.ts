import { streamEvents, type ItemsArrived } from '@hotaru/core';
import type { RequestHandler } from './$types';

const HEARTBEAT_MS = 25_000;

/**
 * Server-sent events for the user's open pages. `items` says how many new items arrived; the
 * page then asks /api/v1/stream/new for the total since it loaded, so a missed event (a
 * reconnect, a sleeping iPad) never leaves the count wrong.
 */
export const GET: RequestHandler = ({ locals, request }) => {
	const userId = locals.user!.id;
	const encoder = new TextEncoder();
	let stop = () => {};

	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (text: string) => {
				try {
					controller.enqueue(encoder.encode(text));
				} catch {
					stop();
				}
			};
			const onItems = (event: ItemsArrived) => {
				if (event.userId === userId) {
					send(`event: items\ndata: ${JSON.stringify({ count: event.count })}\n\n`);
				}
			};
			// Proxies close idle connections; a comment line every 25 s keeps this one open.
			const heartbeat = setInterval(() => send(': ping\n\n'), HEARTBEAT_MS);
			stop = () => {
				clearInterval(heartbeat);
				streamEvents.off('items', onItems);
			};
			streamEvents.on('items', onItems);
			request.signal.addEventListener('abort', () => {
				stop();
				try {
					controller.close();
				} catch {
					// Already closed.
				}
			});
			send('retry: 5000\n: connected\n\n');
		},
		cancel() {
			stop();
		}
	});

	return new Response(body, {
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-cache, no-transform',
			// nginx and Traefik setups otherwise buffer the stream.
			'x-accel-buffering': 'no'
		}
	});
};
