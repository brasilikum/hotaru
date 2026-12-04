import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import {
	filterRules,
	itemSummaries,
	items,
	sources,
	subscriptions,
	userItems
} from '../db/schema.ts';
import { followFeed, previewWebPage, setRecipe } from '../services/follow.ts';
import { createFilterRule } from '../services/filters.ts';
import { addItems, type NewItem } from '../services/items.ts';
import { editSubscription, getSubscription, subscribe, unsubscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { FeedFetchError, unrestrictedDispatcher } from './http.ts';
import { HostPool } from './pool.ts';
import { refreshSource } from './refresh.ts';
import { testServer } from './test-server.ts';
import {
	diffLines,
	normalizeRecipe,
	postDate,
	readWebPage,
	upgradeWebSourceUrls,
	webRequestUrl,
	webSourceUrl,
	type WebRecipe
} from './web-page.ts';

const fetchedAt = new Date('2026-11-21T12:00:00Z');
const pageUrl = 'https://site.test/news/';

const blog = `<!doctype html><html><head><title>Site News</title></head><body>
<nav><a href="/">Home</a><a href="/about">About</a></nav>
<main>
	<article class="post">
		<h2 class="post-title"><a href="/news/second">Second   post</a></h2>
		<time datetime="2026-11-20T09:00:00Z">20 Nov</time>
		<p class="teaser">The <em>newer</em> one.</p>
		<img data-src="/img/2.jpg" alt="">
	</article>
	<article class="post">
		<h2 class="post-title"><a href="/news/first?utm_source=x">First post</a></h2>
		<span class="date">November 3, 2026</span>
		<p class="teaser">The older one.</p>
	</article>
</main>
<footer><a href="/imprint">Imprint</a></footer>
</body></html>`;

const read = (html: string, recipe: WebRecipe, previous?: { hash: string; text: string }) =>
	readWebPage(html, recipe, { pageUrl, fetchedAt, previous });

describe('normalizeRecipe', () => {
	it('tidies a list recipe and leaves out empty fields', () => {
		expect(
			normalizeRecipe({
				mode: 'list',
				item: ' article.post ',
				fields: { title: 'h2', url: '', date: 'time@datetime', author: null }
			})
		).toEqual({
			mode: 'list',
			item: 'article.post',
			fields: { title: 'h2', date: 'time@datetime' }
		});
	});

	it('takes a page recipe with or without a content selector', () => {
		expect(normalizeRecipe({ mode: 'page' })).toEqual({ mode: 'page' });
		expect(normalizeRecipe({ mode: 'page', content: '#changelog' })).toEqual({
			mode: 'page',
			content: '#changelog'
		});
	});

	it('refuses invalid CSS, a missing item selector and unknown modes', () => {
		expect(() => normalizeRecipe({ mode: 'list', item: 'li[[' })).toThrow(/isn’t valid CSS/);
		expect(() => normalizeRecipe({ mode: 'list', item: '' })).toThrow(/selector of a post/);
		expect(() => normalizeRecipe({ mode: 'list', item: 'li', fields: { url: 'a[@href' } })).toThrow(
			/url/
		);
		expect(() => normalizeRecipe({ mode: 'feed' })).toThrow(/mode/);
		expect(() => normalizeRecipe({ mode: 'list', item: 'a'.repeat(301) })).toThrow(/too long/);
	});
});

describe('readWebPage: lists', () => {
	it('reads posts with selectors, attributes and defaults', () => {
		const page = read(blog, {
			mode: 'list',
			item: 'article.post',
			fields: { title: '.post-title', date: 'time@datetime', summary: '.teaser', image: 'img' }
		});
		expect(page.title).toBe('Site News');
		expect(page.listed).toBe(2);
		expect(page.items).toHaveLength(2);
		const byTitle = (title: string) => page.items.find((i) => i.title === title)!;
		expect(byTitle('Second post')).toMatchObject({
			title: 'Second post',
			url: 'https://site.test/news/second',
			publishedAt: new Date('2026-11-20T09:00:00Z'),
			imageUrl: 'https://site.test/img/2.jpg',
			excerpt: 'The newer one.'
		});
		expect(byTitle('Second post').content).toContain('<em>newer</em>');
		// Undated: the fetch time, so it sorts first.
		// A text date the feed parser reads; tracking parameters left out of the link.
		expect(page.items[0]).toMatchObject({
			title: 'First post',
			url: 'https://site.test/news/first',
			undated: true
		});
	});

	it('defaults the link to the first link, the title to the heading, the date to <time>', () => {
		const page = read(blog, { mode: 'list', item: 'article', fields: {} });
		expect(page.items.map((i) => [i.title, i.url, i.undated])).toEqual([
			['First post', 'https://site.test/news/first', true],
			['Second post', 'https://site.test/news/second', false]
		]);
	});

	it('reads a date from text and a link with an explicit attribute', () => {
		const page = read(blog, {
			mode: 'list',
			item: 'article',
			fields: { url: 'h2 a@href', date: '.date' }
		});
		expect(page.items.find((i) => i.title === 'First post')!.publishedAt).toEqual(
			new Date('2026-11-03T00:00:00Z')
		);
	});

	it('doesn’t guess when a given selector finds nothing', () => {
		const html = `<article><a href="/tag/news">News</a><a class="tile" href="/p/1"><h3>One</h3></a></article>
			<article><a href="/tag/news">News</a><p>A featured box without a headline</p></article>`;
		const page = read(html, {
			mode: 'list',
			item: 'article',
			fields: { title: 'h3', url: 'a.tile@href' }
		});
		expect(page.listed).toBe(2);
		expect(page.items.map((i) => [i.title, i.url])).toEqual([['One', 'https://site.test/p/1']]);
		// A link selector that finds nothing leaves the post without a link, not the first one.
		const noLink = read(html, { mode: 'list', item: 'article', fields: { url: 'a.missing@href' } });
		expect(noLink.items.every((i) => i.url === null)).toBe(true);
	});

	it('takes a post that is a link itself', () => {
		const html = `<div class="list"><a class="card" href="/a"><h3>A</h3></a><a class="card" href="/b"><h3>B</h3></a></div>`;
		const page = read(html, { mode: 'list', item: 'a.card', fields: {} });
		expect(page.items.map((i) => i.url).sort()).toEqual([
			'https://site.test/a',
			'https://site.test/b'
		]);
	});

	it('fails with `mapping` when the layout changed', () => {
		expect(() => read(blog, { mode: 'list', item: '.entry', fields: {} })).toThrow(
			expect.objectContaining({
				kind: 'mapping',
				message: expect.stringMatching(/no posts at \.entry/)
			})
		);
		expect(() =>
			read('<div class="post"></div><div class="post"></div>', {
				mode: 'list',
				item: '.post',
				fields: {}
			})
		).toThrow(/finds 2 posts on the page, but none with a title or a link/);
	});
});

describe('readWebPage: watched pages', () => {
	const v1 = `<html><head><title>Pricing</title></head><body><div id="plans"><h2>Plans</h2><p>Basic: $5</p><p>Pro: $10</p></div><footer>© 2026</footer></body></html>`;
	const v2 = v1.replace('Pro: $10', 'Pro: $12').replace('</div>', '<p>Team: $30</p></div>');

	it('keeps the text on the first look, without an item', () => {
		const page = read(v1, { mode: 'page', content: '#plans' });
		expect(page.items).toEqual([]);
		expect(page.snapshot!.text).toBe('Plans\nBasic: $5\nPro: $10');
	});

	it('makes one item per change, with what was added and removed', () => {
		const first = read(v1, { mode: 'page', content: '#plans' });
		expect(read(v1, { mode: 'page', content: '#plans' }, first.snapshot).items).toEqual([]);
		const second = read(v2, { mode: 'page', content: '#plans' }, first.snapshot);
		expect(second.items).toHaveLength(1);
		const [change] = second.items;
		expect(change!.title).toBe('Pricing changed: Pro: $12');
		expect(change!.url).toBe(pageUrl);
		expect(change!.guid).toBe(`change:${second.snapshot!.hash}`);
		expect(change!.content).toContain('<ins>Pro: $12</ins>');
		expect(change!.content).toContain('<ins>Team: $30</ins>');
		expect(change!.content).toContain('<del>Pro: $10</del>');
		expect(change!.publishedAt).toEqual(fetchedAt);
	});

	it('watches the main text without a content selector', () => {
		const article = `<html><head><title>About</title></head><body><nav>Menu</nav><article><h1>About us</h1>${'<p>We make tools for reading the news, slowly and with care. </p>'.repeat(8)}</article></body></html>`;
		const page = read(article, { mode: 'page' });
		expect(page.snapshot!.text).toContain('We make tools');
		expect(page.snapshot!.text).not.toContain('Menu');
	});

	it('fails with `mapping` when the watched part is gone', () => {
		expect(() => read(v1, { mode: 'page', content: '#prices' })).toThrow(
			expect.objectContaining({ kind: 'mapping' })
		);
	});
});

describe('postDate', () => {
	it('reads the dates pages write', () => {
		expect(postDate('2026-11-16 00:00:00 +0000 UTC')).toBe('2026-11-16 00:00:00 +0000');
		expect(postDate('06.11.2026')).toBe('2026-11-06');
		expect(postDate(' Nov  6, 2026 ')).toBe('2026-11-06T00:00:00.000Z');
		expect(postDate('6. November 2026')).toBe('2026-11-06T00:00:00.000Z');
		expect(postDate('2026-11-06')).toBe('2026-11-06');
		expect(postDate('Tue, 10 Nov 2026 10:00:00 GMT')).toBe('Tue, 10 Nov 2026 10:00:00 GMT');
		expect(postDate('yesterday')).toBe('yesterday');
		expect(postDate('  ')).toBeUndefined();
	});
});

describe('diffLines', () => {
	it('finds added and removed lines, in order', () => {
		expect(diffLines(['a', 'b', 'c', 'd'], ['a', 'c', 'x', 'd', 'e'])).toEqual({
			added: ['x', 'e'],
			removed: ['b']
		});
		expect(diffLines([], ['a'])).toEqual({ added: ['a'], removed: [] });
	});
});

// Following and fetching, against a local server.

let page = blog;
let status = 200;
let server: Awaited<ReturnType<typeof testServer>>;

beforeAll(async () => {
	server = await testServer({
		'/news/': (_req, res) =>
			res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(page),
		'/feed.json': (_req, res) =>
			res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
	});
});
afterAll(() => server.close());

const options = () => ({
	dispatcher: unrestrictedDispatcher(),
	pool: new HostPool({ hostSpacingMs: 0 }),
	timeoutMs: 2_000,
	pageImages: false
});
const listRecipe = {
	mode: 'list',
	item: 'article.post',
	fields: { date: 'time@datetime' }
} as const;

let db: Db;
let alice: string;
let bob: string;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	page = blog;
	status = 200;
});

const streamTitles = (userId: string) =>
	db
		.select({ title: items.title })
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.where(eq(userItems.userId, userId))
		.all()
		.map((r) => r.title)
		.sort();

describe('web page sources', () => {
	it('previews a recipe without keeping anything', async () => {
		const preview = await previewWebPage(
			db,
			alice,
			{ url: server.url('/news/'), recipe: listRecipe },
			options()
		);
		expect(preview).toMatchObject({
			url: webSourceUrl(server.url('/news/'), listRecipe),
			title: 'Site News',
			itemCount: 2,
			text: null,
			subscriptionId: null
		});
		expect(preview.items.map((i) => i.title).sort()).toEqual(['First post', 'Second post']);
		expect(db.select().from(sources).all()).toEqual([]);
	});

	it('follows a page with a recipe, one source per page and recipe', async () => {
		const result = await followFeed(
			db,
			alice,
			{ url: `${server.url('/news/')}#top`, recipe: listRecipe },
			options()
		);
		expect(result.created).toBe(true);
		expect(result.refresh?.newItems).toBe(2);
		expect(result.subscription).toMatchObject({
			type: 'web',
			url: webSourceUrl(server.url('/news/'), listRecipe),
			title: 'Site News',
			recipe: listRecipe,
			recipeBroken: null
		});
		expect(streamTitles(alice)).toEqual(['First post', 'Second post']);

		// The same recipe is the same source, fetched once: no fetch for the second follower.
		const same = await followFeed(
			db,
			bob,
			{ url: server.url('/news/'), recipe: listRecipe },
			options()
		);
		expect(same.subscription.sourceId).toBe(result.subscription.sourceId);
		expect(same.refresh).toBeUndefined();
		expect(streamTitles(bob)).toEqual(['First post', 'Second post']);

		// Another recipe for the same page is a source of its own (SI-572).
		const other = await followFeed(
			db,
			createUser(db, 'carol'),
			{ url: server.url('/news/'), recipe: { mode: 'page' } },
			options()
		);
		expect(other.subscription.sourceId).not.toBe(result.subscription.sourceId);
		expect(other.subscription.recipe).toEqual({ mode: 'page' });
		expect(db.select().from(sources).all()).toHaveLength(2);
	});

	it('keeps nothing when the first fetch fails or the recipe finds nothing', async () => {
		await expect(
			followFeed(
				db,
				alice,
				{ url: server.url('/news/'), recipe: { ...listRecipe, item: '.nope' } },
				options()
			)
		).rejects.toThrow(FeedFetchError);
		await expect(
			followFeed(db, alice, { url: server.url('/feed.json'), recipe: listRecipe }, options())
		).rejects.toMatchObject({ kind: 'not_page' });
		expect(db.select().from(sources).all()).toEqual([]);
	});

	it('flags a broken recipe, and clears the flag once a new recipe works', async () => {
		const { subscription } = await followFeed(
			db,
			alice,
			{ url: server.url('/news/'), recipe: listRecipe },
			options()
		);
		page = blog.replaceAll('class="post"', 'class="entry"');
		const failed = await refreshSource(db, subscription.sourceId, options());
		expect(failed.outcome).toBe('failed');
		expect(failed.error?.kind).toBe('mapping');
		expect(getSubscription(db, alice, subscription.id)).toMatchObject({
			recipeBroken: expect.stringMatching(/no posts at article\.post/),
			consecutiveFailures: 1
		});

		// A failure that isn't the recipe's leaves the flag as it is.
		status = 500;
		await refreshSource(db, subscription.sourceId, options());
		expect(getSubscription(db, alice, subscription.id)!.recipeBroken).not.toBeNull();
		status = 200;

		expect(setRecipe(db, bob, subscription.id, listRecipe)).toBeUndefined();
		setRecipe(db, alice, subscription.id, { ...listRecipe, item: 'article.entry' });
		const fixed = await refreshSource(db, subscription.sourceId, options());
		expect(fixed.outcome).toBe('updated');
		expect(getSubscription(db, alice, subscription.id)).toMatchObject({
			recipe: { item: 'article.entry' },
			recipeBroken: null,
			consecutiveFailures: 0
		});
	});

	it('watches a single page: a change is an item, the same page again is none', async () => {
		page = `<html><head><title>Changelog</title></head><body><ul id="log"><li>1.0 first</li></ul></body></html>`;
		const { subscription, refresh } = await followFeed(
			db,
			alice,
			{ url: server.url('/news/'), recipe: { mode: 'page', content: '#log' } },
			options()
		);
		expect(refresh?.newItems).toBe(0);

		expect((await refreshSource(db, subscription.sourceId, options())).newItems).toBe(0);
		page = page.replace('<li>1.0', '<li>1.1 second</li><li>1.0');
		expect((await refreshSource(db, subscription.sourceId, options())).newItems).toBe(1);
		page = page.replace('<li>1.1', '<li>1.2 third</li><li>1.1');
		// Both changes link to the page: they're told apart by guid.
		expect((await refreshSource(db, subscription.sourceId, options())).newItems).toBe(1);
		expect(streamTitles(alice)).toEqual([
			'Changelog changed: 1.1 second',
			'Changelog changed: 1.2 third'
		]);
		const config = db.select().from(sources).get()!.config;
		expect(config.snapshot).toMatchObject({ text: '1.2 third\n1.1 second\n1.0 first' });
		expect(config.recipe).toEqual({ mode: 'page', content: '#log' });

		// A new recipe starts over: no change item for the different text it watches.
		setRecipe(db, alice, subscription.id, { mode: 'page' });
		expect(db.select().from(sources).get()!.config.snapshot).toBeUndefined();
	});
});

describe('webSourceUrl', () => {
	it('stands for the page and the recipe, never for the fragment the page had', () => {
		const url = webSourceUrl(`${pageUrl}#top`, listRecipe);
		expect(url).toMatch(/^https:\/\/site\.test\/news\/#hotaru-recipe=[\da-f]{12}$/);
		expect(webRequestUrl(url)).toBe(pageUrl);
		// The same recipe, however it was written, is the same URL; another recipe is another.
		expect(webSourceUrl(pageUrl, normalizeRecipe({ ...listRecipe, item: ' article.post ' }))).toBe(
			url
		);
		expect(webSourceUrl(pageUrl, { ...listRecipe, item: 'article' })).not.toBe(url);
		expect(webSourceUrl(pageUrl, { mode: 'page' })).not.toBe(
			webSourceUrl(pageUrl, { mode: 'page', content: '#log' })
		);
	});

	it('gives web pages followed before SI-572 their recipe URL, once', () => {
		db.insert(sources)
			.values([
				{ type: 'web', url: pageUrl, config: { recipe: listRecipe } },
				{ type: 'rss', url: 'https://site.test/feed.xml' }
			])
			.run();
		expect(upgradeWebSourceUrls(db)).toBe(1);
		expect(upgradeWebSourceUrls(db)).toBe(0);
		expect(
			db
				.select({ url: sources.url })
				.from(sources)
				.all()
				.map((s) => s.url)
				.sort()
		).toEqual(['https://site.test/feed.xml', webSourceUrl(pageUrl, listRecipe)]);
	});
});

describe('recipes per account (SI-572)', () => {
	const fixed = { ...listRecipe, item: 'article.entry' };
	const follow = (userId: string, recipe: WebRecipe = listRecipe) =>
		followFeed(db, userId, { url: server.url('/news/'), recipe }, options());
	const sourceOf = (userId: string, subscriptionId: string) =>
		getSubscription(db, userId, subscriptionId)!;

	it('changes a recipe nobody else uses in place: the items, history and schedule stay', async () => {
		const { subscription } = await follow(alice);
		page = blog.replaceAll('class="post"', 'class="entry"');
		await refreshSource(db, subscription.sourceId, options());
		expect(sourceOf(alice, subscription.id).recipeBroken).not.toBeNull();

		const set = setRecipe(db, alice, subscription.id, fixed)!;
		expect(set.sourceId).toBe(subscription.sourceId);
		expect(sourceOf(alice, subscription.id)).toMatchObject({
			url: webSourceUrl(server.url('/news/'), fixed),
			recipe: fixed,
			recipeBroken: null,
			lastFetchedAt: expect.any(Date)
		});
		expect(streamTitles(alice)).toEqual(['First post', 'Second post']);
		expect((await refreshSource(db, set.sourceId, options())).outcome).not.toBe('failed');
		expect(streamTitles(alice)).toEqual(['First post', 'Second post']);
		expect(db.select().from(sources).all()).toHaveLength(1);
	});

	it('takes the page’s earlier addresses along, with the new recipe', async () => {
		const { subscription } = await follow(alice);
		const old = `${server.url('/old-news/')}`;
		db.update(sources)
			.set({
				config: { recipe: listRecipe, previousUrls: [webSourceUrl(old, listRecipe)] }
			})
			.run();
		setRecipe(db, alice, subscription.id, fixed);
		expect(db.select().from(sources).get()!.config.previousUrls).toEqual([
			webSourceUrl(old, fixed)
		]);
		// Following the old address with the old recipe is a source of its own, not Alice's.
		const bobs = subscribe(db, bob, {
			type: 'web',
			url: webSourceUrl(old, listRecipe),
			config: { recipe: listRecipe }
		});
		expect(bobs.source.id).not.toBe(subscription.sourceId);
	});

	it('never changes the recipe of others who follow the same page', async () => {
		const first = await follow(alice);
		const second = await follow(bob);
		expect(second.subscription.sourceId).toBe(first.subscription.sourceId);

		page = blog.replaceAll('class="post"', 'class="entry"');
		const set = setRecipe(db, alice, first.subscription.id, fixed)!;
		expect(set.sourceId).not.toBe(first.subscription.sourceId);
		expect(sourceOf(alice, first.subscription.id)).toMatchObject({
			sourceId: set.sourceId,
			recipe: fixed
		});
		expect(sourceOf(bob, second.subscription.id)).toMatchObject({
			sourceId: first.subscription.sourceId,
			url: webSourceUrl(server.url('/news/'), listRecipe),
			recipe: listRecipe
		});

		// Bob's change in turn leaves Alice's alone; his recipe matches hers, so he joins her source.
		setRecipe(db, bob, second.subscription.id, fixed);
		expect(sourceOf(bob, second.subscription.id).sourceId).toBe(set.sourceId);
		expect(sourceOf(alice, first.subscription.id).recipe).toEqual(fixed);
		expect(
			db
				.select()
				.from(subscriptions)
				.where(eq(subscriptions.sourceId, first.subscription.sourceId))
				.all()
		).toEqual([]);
	});

	it('moves the subscription with its settings, rules and items', async () => {
		const first = await follow(alice);
		await follow(bob);
		editSubscription(db, alice, first.subscription.id, {
			title: 'My news',
			tags: ['Reading'],
			weight: 1.5
		});
		const rule = createFilterRule(db, alice, {
			conditions: [
				{ type: 'source', sourceId: first.subscription.sourceId },
				{ type: 'text', field: 'title', value: 'nothing like this' }
			]
		});
		const [starred] = db
			.select({ itemId: userItems.itemId })
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.where(and(eq(userItems.userId, alice), eq(items.title, 'First post')))
			.all();
		db.update(userItems)
			.set({ starredAt: new Date() })
			.where(and(eq(userItems.userId, alice), eq(userItems.itemId, starred!.itemId)))
			.run();

		const set = setRecipe(db, alice, first.subscription.id, { mode: 'page' })!;
		expect(sourceOf(alice, first.subscription.id)).toMatchObject({
			sourceId: set.sourceId,
			title: 'My news',
			tags: ['Reading'],
			weight: 1.5
		});
		expect(
			db
				.select({ conditions: filterRules.conditions })
				.from(filterRules)
				.where(eq(filterRules.id, rule.id))
				.get()!.conditions
		).toContainEqual({ type: 'source', sourceId: set.sourceId });
		// Alice's items come along as copies in her new source, starred as before; Bob's stay.
		expect(streamTitles(alice)).toEqual(['First post', 'Second post']);
		expect(streamTitles(bob)).toEqual(['First post', 'Second post']);
		const mine = db
			.select({ sourceId: items.sourceId, title: items.title, starredAt: userItems.starredAt })
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.where(eq(userItems.userId, alice))
			.all();
		expect(mine.every((i) => i.sourceId === set.sourceId)).toBe(true);
		expect(mine.find((i) => i.title === 'First post')!.starredAt).toEqual(expect.any(Date));
		expect(mine.find((i) => i.title === 'Second post')!.starredAt).toBeNull();
	});

	it('keeps the items, read and summarized, when fixing a recipe others share', async () => {
		const first = await follow(alice);
		const second = await follow(bob);
		const aliceItems = () =>
			db
				.select({ id: items.id, title: items.title, readAt: userItems.readAt })
				.from(userItems)
				.innerJoin(items, eq(items.id, userItems.itemId))
				.where(eq(userItems.userId, alice))
				.all();
		const before = aliceItems();
		db.update(userItems).set({ readAt: new Date() }).where(eq(userItems.userId, alice)).run();
		db.insert(itemSummaries)
			.values({ itemId: before[0]!.id, language: 'en', summary: 'In short.', model: 'test/model' })
			.run();

		page = blog.replaceAll('class="post"', 'class="entry"');
		await refreshSource(db, first.subscription.sourceId, options());
		const set = setRecipe(db, alice, first.subscription.id, fixed)!;
		const refresh = await refreshSource(db, set.sourceId, options());
		expect(refresh.outcome).not.toBe('failed');
		// The fetch stores the posts as the new recipe reads them, for others to come; Alice has
		// them as her copies already: no duplicates, nothing unread again.
		expect(refresh.newItems).toBe(2);
		const after = aliceItems();
		expect(after.map((i) => i.title).sort()).toEqual(['First post', 'Second post']);
		expect(after.every((i) => i.readAt)).toBe(true);
		const copy = after.find((i) => i.title === before[0]!.title)!;
		expect(
			db.select().from(itemSummaries).where(eq(itemSummaries.itemId, copy.id)).get()
		).toMatchObject({ summary: 'In short.' });
		// Bob, still on the broken recipe, has his items as they were.
		expect(sourceOf(bob, second.subscription.id).recipe).toEqual(listRecipe);
		expect(streamTitles(bob)).toEqual(['First post', 'Second post']);
	});

	it('never gives an account’s carried copies to another account', async () => {
		const first = await follow(alice);
		await follow(bob);
		const carol = createUser(db, 'carol');
		const set = setRecipe(db, alice, first.subscription.id, fixed)!;
		page = blog.replaceAll('class="post"', 'class="entry"');
		await refreshSource(db, set.sourceId, options());
		const copies = () =>
			db
				.select({ guid: items.guid })
				.from(items)
				.where(eq(items.sourceId, set.sourceId))
				.all()
				.filter((i) => i.guid.startsWith('carried:'));
		expect(copies()).toHaveLength(2);

		// Carol follows with Alice's new recipe: she gets the posts as the recipe reads them.
		const joined = await follow(carol, fixed);
		expect(joined.subscription.sourceId).toBe(set.sourceId);
		const carols = db
			.select({ guid: items.guid })
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.where(eq(userItems.userId, carol))
			.all();
		expect(carols).toHaveLength(2);
		expect(carols.some((i) => i.guid.startsWith('carried:'))).toBe(false);
		expect(streamTitles(alice)).toEqual(['First post', 'Second post']);

		// Alice stops following: her copies go, the posts stay for Carol.
		unsubscribe(db, alice, first.subscription.id);
		expect(copies()).toEqual([]);
		expect(streamTitles(carol)).toEqual(['First post', 'Second post']);
	});

	it('keeps a feed’s guids out of the carried namespace', async () => {
		const { subscription } = await follow(alice);
		await follow(bob);
		const fake = `carried:${alice}:https://evil.test/post`;
		const added = addItems(db, subscription.sourceId, [
			{
				guid: fake,
				url: 'https://evil.test/post',
				title: 'Spoof',
				publishedAt: fetchedAt
			} as NewItem
		]);
		expect(added).toBe(1);
		// It's an ordinary item: both get it, and Alice's unfollow doesn't remove it for Bob.
		expect(streamTitles(alice)).toContain('Spoof');
		expect(streamTitles(bob)).toContain('Spoof');
		expect(db.select().from(items).where(eq(items.title, 'Spoof')).get()!.guid).toBe(
			`fetched:${fake}`
		);
		unsubscribe(db, alice, subscription.id);
		expect(streamTitles(bob)).toContain('Spoof');
	});

	it('joins a source others use already without giving them the copies', async () => {
		const first = await follow(alice);
		const bobs = await follow(bob, { mode: 'page' });
		db.update(userItems).set({ readAt: new Date() }).where(eq(userItems.userId, alice)).run();
		setRecipe(db, alice, first.subscription.id, { mode: 'page' });
		expect(sourceOf(alice, first.subscription.id).sourceId).toBe(bobs.subscription.sourceId);
		// Bob's watched page has no items; Alice's two posts came along as her copies, read.
		expect(streamTitles(bob)).toEqual([]);
		expect(streamTitles(alice)).toEqual(['First post', 'Second post']);
		expect(
			db
				.select({ readAt: userItems.readAt })
				.from(userItems)
				.where(eq(userItems.userId, alice))
				.all()
		).toEqual([{ readAt: expect.any(Date) }, { readAt: expect.any(Date) }]);
	});

	it('refuses a recipe the user follows the page with already', async () => {
		const first = await follow(alice);
		const second = await follow(alice, { mode: 'page' });
		expect(() => setRecipe(db, alice, first.subscription.id, { mode: 'page' })).toThrow(/already/);
		expect(sourceOf(alice, first.subscription.id).sourceId).toBe(first.subscription.sourceId);
		expect(sourceOf(alice, second.subscription.id).recipe).toEqual({ mode: 'page' });
	});
});
