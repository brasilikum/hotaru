// Test helper: a local HTTP server whose routes the test defines.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Route = (req: IncomingMessage, res: ServerResponse) => void;

export async function testServer(routes: Record<string, Route>) {
	const hits: Record<string, number> = {};
	const server = createServer((req, res) => {
		const path = new URL(req.url ?? '/', 'http://x').pathname;
		hits[path] = (hits[path] ?? 0) + 1;
		const route = routes[path];
		if (route) return route(req, res);
		res.writeHead(404).end('not found');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: (path: string) => `http://127.0.0.1:${port}${path}`,
		hits,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			})
	};
}

export const rss = (items: Array<{ guid: string; title: string; link?: string; date?: string }>) =>
	`<?xml version="1.0"?><rss version="2.0"><channel><title>Test feed</title><link>https://site.test/</link>${items
		.map(
			(i) =>
				`<item><guid>${i.guid}</guid><title>${i.title}</title>${i.link ? `<link>${i.link}</link>` : ''}<pubDate>${i.date ?? 'Tue, 10 Nov 2026 10:00:00 GMT'}</pubDate></item>`
		)
		.join('')}</channel></rss>`;
