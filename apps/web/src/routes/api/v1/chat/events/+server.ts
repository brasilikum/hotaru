import { chat, chatJson } from '#lib/server/chat.ts';
import type { RequestHandler } from './$types';

const HEARTBEAT_MS = 25_000;

/**
 * Server-sent events of your agent chat (SI-547): a `chat` event with the whole view now and after
 * every change, the answer as it's written included. Every open page follows the same watch.
 */
export const GET: RequestHandler = ({ locals, request }) => {
	const userId = locals.user!.id;
	const current = chat();
	const encoder = new TextEncoder();
	let stop = () => {};

	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			let closed = false;
			const close = () => {
				if (closed) return;
				closed = true;
				stop();
				try {
					controller.close();
				} catch {
					// Already closed.
				}
			};
			const send = (text: string) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(text));
				} catch {
					close();
				}
			};
			request.signal.addEventListener('abort', close);
			send('retry: 3000\n: connected\n\n');
			// Proxies close idle connections; a comment line every 25 s keeps this one open.
			const heartbeat = setInterval(() => send(': ping\n\n'), HEARTBEAT_MS);
			let unwatch = () => {};
			stop = () => {
				clearInterval(heartbeat);
				unwatch();
			};
			try {
				unwatch = await current.watch(userId, (view) =>
					send(`event: chat\ndata: ${JSON.stringify(chatJson(view))}\n\n`)
				);
				if (closed) unwatch();
			} catch {
				close();
			}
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
