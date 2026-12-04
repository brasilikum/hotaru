import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items } from '../db/schema.ts';
import { extractArticle, ExtractionError } from '../feeds/extract.ts';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { HostPool } from '../feeds/pool.ts';
import { refreshSource } from '../feeds/refresh.ts';
import { testServer } from '../feeds/test-server.ts';
import { loadFullArticle } from './full-article.ts';
import { addItems, getItem, stream } from './items.ts';
import { editSubscription, subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

const paragraph = (n: number) =>
	`<p>Paragraph ${n} of the article. Fireflies flash to find each other in the dark, and each species keeps its own rhythm. The light is cold: nearly all of the energy becomes light.</p>`;

const article = (title: string, paragraphs = 12) => `<!doctype html><html><head>
	<title>${title} | Example</title>
	<meta property="og:image" content="/share/${encodeURIComponent(title)}.jpg">
</head><body>
	<nav><a href="/">Home</a> <a href="/about">About</a></nav>
	<article><h1>${title}</h1>${Array.from({ length: paragraphs }, (_, i) => paragraph(i + 1)).join('')}
	<p><a href="/related">A relative link</a></p></article>
	<footer>© Example</footer>
</body></html>`;

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
	const html = (body: string) => (_req: unknown, res: import('node:http').ServerResponse) =>
		res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
	server = await testServer({
		'/article': html(article('The whole story')),
		'/teaser-page': html('<html><body><p>Subscribe to read this article.</p></body></html>'),
		'/consented': (_req, res) => res.writeHead(302, { location: '/consent/choices' }).end(),
		'/consent/choices': html(article('Your privacy choices')),
		'/pdf': (_req, res) => res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF'),
		'/forbidden': (_req, res) => res.writeHead(403).end(),
		'/feed': (_req, res) =>
			res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(`<?xml version="1.0"?>
<rss version="2.0"><channel><title>Teasers</title><link>${server.url('/')}</link>
<item><guid>a</guid><title>Teaser</title><link>${server.url('/article')}</link>
<description>Only the first sentence.</description><pubDate>${new Date().toUTCString()}</pubDate></item>
</channel></rss>`)
	});
});
afterAll(() => server.close());

const options = { dispatcher: unrestrictedDispatcher() };

describe('extracting an article', () => {
	it('finds the main text, absolute links and the share image', async () => {
		const result = await extractArticle(server.url('/article'), options);
		expect(result.content).toContain('Paragraph 12 of the article.');
		expect(result.content).not.toContain('© Example');
		expect(result.content).toContain(`href="${server.url('/related')}"`);
		expect(result.textLength).toBeGreaterThan(1500);
		expect(result.image).toBe(server.url('/share/The%20whole%20story.jpg'));
	});

	it.each([
		['/teaser-page', 'no_article', 'No article found on the page'],
		['/consented', 'consent', 'cookie-consent page'],
		['/pdf', 'not_html', 'isn’t a web page'],
		['/forbidden', 'fetch', 'HTTP 403']
	])('explains why %s has no article', async (path, kind, message) => {
		const error = await extractArticle(server.url(path), options).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ExtractionError);
		expect(error).toMatchObject({ kind });
		expect((error as Error).message).toContain(message);
		// The reader sees the message: it never names the address.
		expect((error as Error).message).not.toContain('127.0.0.1');
	});

	it('refuses a page with no more text than the feed already has', async () => {
		await expect(
			extractArticle(server.url('/article'), { ...options, existingText: 'x'.repeat(5000) })
		).rejects.toMatchObject({ kind: 'not_longer' });
	});
});

describe('loading the full article', () => {
	let db: Db;
	let alice: string;
	let bob: string;
	beforeEach(() => {
		({ db } = testDb());
		alice = createUser(db, 'alice');
		bob = createUser(db, 'bob');
	});

	function teaser(url: string) {
		const { source } = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' });
		addItems(db, source.id, [
			{
				guid: url,
				url,
				title: 'Teaser',
				excerpt: 'Only the first sentence.',
				content: '<p>Only the first sentence.</p>',
				publishedAt: new Date()
			}
		]);
		return stream(db, alice)[0]!.itemId;
	}

	it('replaces the teaser with the article, once, for every reader', async () => {
		const itemId = teaser(server.url('/article'));
		const hits = server.hits['/article'] ?? 0;

		expect(await loadFullArticle(db, alice, itemId, options)).toEqual({ ok: true });
		const item = getItem(db, alice, itemId)!;
		expect(item.content).toContain('Paragraph 12 of the article.');
		expect(item.contentExtractedAt).toBeInstanceOf(Date);
		expect(item.extractionError).toBeNull();

		// Loaded once: asking again, or twice at once, fetches nothing.
		await Promise.all([1, 2].map(() => loadFullArticle(db, alice, itemId, options)));
		expect(server.hits['/article']).toBe(hits + 1);
	});

	it('stores why it failed, and only works on the user’s own items', async () => {
		const itemId = teaser(server.url('/consented'));
		expect(await loadFullArticle(db, bob, itemId, options)).toMatchObject({
			ok: false,
			reason: 'not_found'
		});

		const result = await loadFullArticle(db, alice, itemId, options);
		expect(result).toMatchObject({ ok: false, reason: 'extraction' });
		const item = getItem(db, alice, itemId)!;
		expect(item.extractionError).toContain('cookie-consent page');
		expect(item.content).toBe('<p>Only the first sentence.</p>');
		expect(item.contentExtractedAt).toBeNull();
	});

	it('loads it again after the retention pruned it', async () => {
		const itemId = teaser(server.url('/article'));
		await loadFullArticle(db, alice, itemId, options);
		db.update(items)
			.set({ content: null, contentPrunedAt: new Date() })
			.where(eq(items.id, itemId))
			.run();
		const hits = server.hits['/article'] ?? 0;
		await loadFullArticle(db, alice, itemId, options);
		expect(server.hits['/article']).toBe(hits + 1);
		expect(getItem(db, alice, itemId)!.contentPrunedAt).toBeNull();
	});

	it('loads new items of a source set to "always" when they arrive', async () => {
		const { source, subscription } = subscribe(db, alice, {
			type: 'rss',
			url: server.url('/feed')
		});
		const refresh = { ...options, pool: new HostPool({ hostSpacingMs: 0 }), pageImages: false };

		await refreshSource(db, source.id, refresh);
		const [plain] = stream(db, alice);
		expect(getItem(db, alice, plain!.itemId)!.contentExtractedAt).toBeNull();

		// Another item arrives after the switch is on.
		db.delete(items).run();
		editSubscription(db, alice, subscription.id, { fullArticle: true });
		await refreshSource(db, source.id, refresh);
		const [full] = stream(db, alice);
		const item = getItem(db, alice, full!.itemId)!;
		expect(item.content).toContain('Paragraph 12 of the article.');
		expect(item.contentExtractedAt).toBeInstanceOf(Date);
		// The article's page also gave the card its image.
		expect(item.imageUrl).toBe(server.url('/share/The%20whole%20story.jpg'));
	});
});
