import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	detectCharset,
	FeedFetchError,
	fetchDocument,
	isPrivateAddress,
	unrestrictedDispatcher
} from './http.ts';
import { rss, testServer } from './test-server.ts';

let server: Awaited<ReturnType<typeof testServer>>;
const dispatcher = unrestrictedDispatcher();
const feed = rss([{ guid: '1', title: 'One' }]);

beforeAll(async () => {
	server = await testServer({
		'/feed': (req, res) => {
			if (req.headers['if-none-match'] === '"v1"') return res.writeHead(304).end();
			res.writeHead(200, { 'content-type': 'application/rss+xml', etag: '"v1"' }).end(feed);
		},
		'/moved': (_req, res) => res.writeHead(301, { location: '/moved-again' }).end(),
		'/moved-again': (_req, res) => res.writeHead(308, { location: '/feed' }).end(),
		'/temporary': (_req, res) => res.writeHead(302, { location: '/moved-again' }).end(),
		'/loop': (_req, res) => res.writeHead(302, { location: '/loop' }).end(),
		'/gone': (_req, res) => res.writeHead(410).end(),
		'/limited': (_req, res) => res.writeHead(429, { 'retry-after': '120' }).end(),
		'/latin1': (_req, res) =>
			res
				.writeHead(200, { 'content-type': 'text/xml' })
				.end(
					Buffer.from(
						'<?xml version="1.0" encoding="ISO-8859-1"?><rss version="2.0"><channel><title>Köln</title></channel></rss>',
						'latin1'
					)
				),
		'/huge': (_req, res) => {
			res.writeHead(200, { 'content-type': 'text/xml' });
			res.end('x'.repeat(2048));
		},
		'/slow': () => {
			// Never answers.
		}
	});
});
afterAll(() => server.close());

describe('fetchDocument', () => {
	it('fetches a feed and stores its validators; an unchanged feed is a 304', async () => {
		const first = await fetchDocument(server.url('/feed'), { dispatcher });
		expect(first).toMatchObject({ status: 'ok', etag: '"v1"', body: feed });
		const second = await fetchDocument(server.url('/feed'), { dispatcher, etag: '"v1"' });
		expect(second.status).toBe('not_modified');
	});

	it('follows redirects and reports a permanent move only when every hop is permanent', async () => {
		const permanent = await fetchDocument(server.url('/moved'), { dispatcher });
		expect(permanent).toMatchObject({ status: 'ok', permanentUrl: server.url('/feed') });
		const temporary = await fetchDocument(server.url('/temporary'), { dispatcher });
		expect(temporary.status).toBe('ok');
		expect(temporary.permanentUrl).toBeUndefined();
	});

	it('classifies failures', async () => {
		const failure = (path: string, options = {}) =>
			fetchDocument(server.url(path), { dispatcher, ...options }).then(
				() => undefined,
				(error: FeedFetchError) => error
			);
		expect(await failure('/gone')).toMatchObject({ kind: 'http', httpStatus: 410 });
		expect(await failure('/missing')).toMatchObject({ kind: 'http', httpStatus: 404 });
		expect(await failure('/limited')).toMatchObject({ httpStatus: 429, retryAfterMs: 120_000 });
		expect(await failure('/loop')).toMatchObject({
			kind: 'http',
			message: 'More than 5 redirects'
		});
		expect(await failure('/huge', { maxBytes: 1024 })).toMatchObject({ kind: 'too_large' });
		expect(await failure('/slow', { timeoutMs: 200 })).toMatchObject({ kind: 'timeout' });
	});

	it('decodes the charset the XML declares', async () => {
		const result = await fetchDocument(server.url('/latin1'), { dispatcher });
		expect(result.status === 'ok' && result.body).toContain('<title>Köln</title>');
	});

	it('refuses private addresses by default', async () => {
		await expect(fetchDocument(server.url('/feed'))).rejects.toMatchObject({ kind: 'blocked' });
		await expect(fetchDocument('http://localhost:8080/feed')).rejects.toMatchObject({
			kind: 'blocked'
		});
		await expect(fetchDocument('http://[::1]:8080/feed')).rejects.toMatchObject({
			kind: 'blocked'
		});
	});
});

describe('isPrivateAddress', () => {
	it.each([
		['127.0.0.1', true],
		['10.1.2.3', true],
		['172.20.0.5', true],
		['192.168.1.1', true],
		['169.254.169.254', true],
		['100.64.0.1', true],
		['::1', true],
		['fd00::1', true],
		['fe80::1', true],
		['::ffff:127.0.0.1', true],
		['::ffff:7f00:1', true],
		['::', true],
		['::10.0.0.1', true],
		['64:ff9b::10.0.0.1', true],
		['64:ff9b::a9fe:a9fe', true],
		['64:ff9b::8.8.8.8', false],
		['64:ff9b:1::1', true],
		['2002:a00:1::1', true],
		['2002:808:808::1', false],
		['2001:0:4136:e378:8000:63bf:3fff:fdd2', true],
		['100::1', true],
		['::ffff:8.8.8.8', false],
		['8.8.8.8', false],
		['2606:4700::1111', false],
		['example.com', false]
	])('%s → %s', (address, expected) => {
		expect(isPrivateAddress(address)).toBe(expected);
	});
});

describe('detectCharset', () => {
	const bytes = (text: string) => new TextEncoder().encode(text);
	it('prefers a BOM, then the XML declaration, then the header', () => {
		expect(
			detectCharset(new Uint8Array([0xef, 0xbb, 0xbf, 0x3c]), 'text/xml; charset=latin1')
		).toBe('utf-8');
		expect(
			detectCharset(
				bytes('<?xml version="1.0" encoding="windows-1252"?>'),
				'text/xml; charset=utf-8'
			)
		).toBe('windows-1252');
		expect(detectCharset(bytes('<rss>'), 'text/xml; charset=ISO-8859-1')).toBe('windows-1252');
		expect(detectCharset(bytes('<rss>'), 'text/xml; charset=nonsense')).toBe('utf-8');
	});
});
