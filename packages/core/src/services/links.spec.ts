import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, sources, subscriptions, userItems } from '../db/schema.ts';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { HostPool } from '../feeds/pool.ts';
import { refreshSource } from '../feeds/refresh.ts';
import { testServer } from '../feeds/test-server.ts';
import { dueSources } from '../scheduler/scheduler.ts';
import { addLink, LINKS_TITLE, linksSourceUrl } from './links.ts';
import { getSubscription, listSubscriptions, unsubscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

const paragraph =
	'Hotaru reads the page once and keeps the article, so the summary has the whole text to work with. ';

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
	server = await testServer({
		'/article': (_req, res) =>
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
				`<html><head><title>Fallback title</title>
				<meta property="og:title" content="Fireflies at dusk">
				<meta name="description" content="Why fireflies glow.">
				<meta name="author" content="Jane Doe">
				<meta property="og:image" content="/firefly.jpg"></head>
				<body><nav>Menu</nav><article><h1>Fireflies at dusk</h1>${`<p>${paragraph.repeat(3)}</p>`.repeat(4)}</article></body></html>`
			),
		'/moved': (_req, res) => res.writeHead(301, { location: '/article?utm_source=x' }).end(),
		'/paper.pdf': (_req, res) =>
			res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF'),
		'/gone': (_req, res) => res.writeHead(410).end()
	});
});
afterAll(() => server.close());

const options = {
	dispatcher: unrestrictedDispatcher(),
	pool: new HostPool({ hostSpacingMs: 0 }),
	now: () => new Date('2026-11-21T09:00:00Z')
};

let db: Db;
let alice: string;
let bob: string;
beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

describe('addLink', () => {
	it('adds the page as an item of the user’s own links source', async () => {
		const result = await addLink(db, alice, server.url('/article'), options);
		expect(result).toMatchObject({ created: true, title: 'Fireflies at dusk' });

		const item = db.select().from(items).where(eq(items.id, result.itemId)).get()!;
		expect(item).toMatchObject({
			url: server.url('/article'),
			author: 'Jane Doe',
			excerpt: 'Why fireflies glow.',
			imageUrl: server.url('/firefly.jpg'),
			publishedAt: options.now(),
			textSource: 'article'
		});
		expect(item.content).toContain('keeps the article');
		expect(item.contentExtractedAt).toEqual(options.now());

		const [subscription] = listSubscriptions(db, alice);
		expect(subscription).toMatchObject({
			type: 'link',
			url: linksSourceUrl(alice),
			title: LINKS_TITLE,
			alwaysShow: true
		});
		expect(db.select().from(userItems).where(eq(userItems.userId, alice)).all()).toHaveLength(1);
		// Only Alice's: Bob has his own links.
		expect(db.select().from(userItems).where(eq(userItems.userId, bob)).all()).toHaveLength(0);
	});

	it('doesn’t add a link twice, after redirects and tracking parameters either', async () => {
		const first = await addLink(db, alice, server.url('/article'), options);
		const again = await addLink(db, alice, server.url('/article?utm_campaign=y'), options);
		const moved = await addLink(db, alice, server.url('/moved'), options);
		expect(again).toEqual({ ...first, created: false });
		expect(moved).toEqual({ ...first, created: false });
		expect(db.select().from(items).all()).toHaveLength(1);
		expect(db.select().from(subscriptions).all()).toHaveLength(1);
	});

	it('brings a link back after an unsubscribe from the links source, still always shown', async () => {
		const first = await addLink(db, alice, server.url('/article'), options);
		const [subscription] = listSubscriptions(db, alice);
		unsubscribe(db, alice, subscription!.id);
		expect(db.select().from(userItems).where(eq(userItems.userId, alice)).all()).toHaveLength(0);

		const again = await addLink(db, alice, server.url('/article'), options);
		expect(again).toEqual({ ...first, created: false });
		expect(db.select().from(userItems).where(eq(userItems.userId, alice)).all()).toHaveLength(1);
		expect(listSubscriptions(db, alice)[0]).toMatchObject({ type: 'link', alwaysShow: true });
	});

	it('adds a link that isn’t a web page by its address', async () => {
		const result = await addLink(db, alice, server.url('/paper.pdf'), options);
		expect(result.title).toBe(`127.0.0.1:${new URL(server.url('/')).port}/paper.pdf`);
	});

	it('keeps nothing when the page fails', async () => {
		await expect(addLink(db, alice, server.url('/gone'), options)).rejects.toMatchObject({
			kind: 'http',
			httpStatus: 410
		});
		expect(db.select().from(items).all()).toHaveLength(0);
	});

	it('is never fetched by the scheduler, and a refresh changes nothing', async () => {
		const { itemId } = await addLink(db, alice, server.url('/article'), options);
		const source = db.select().from(sources).where(eq(sources.type, 'link')).get()!;
		expect(dueSources(db, new Date('2030-01-01'), 10)).not.toContain(source.id);
		expect(await refreshSource(db, source.id, options)).toMatchObject({ outcome: 'not_modified' });
		expect(db.select().from(items).where(eq(items.id, itemId)).get()).toBeDefined();
		const subscription = listSubscriptions(db, alice)[0]!;
		expect(getSubscription(db, alice, subscription.id)?.consecutiveFailures).toBe(0);
	});

	it('refuses an address that isn’t http(s)', async () => {
		await expect(addLink(db, alice, 'javascript:alert(1)', options)).rejects.toThrow(
			/http and https/
		);
	});
});
