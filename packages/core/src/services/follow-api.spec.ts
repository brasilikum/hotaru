import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, sources, userItems } from '../db/schema.ts';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { HostPool } from '../feeds/pool.ts';
import { refreshSource } from '../feeds/refresh.ts';
import { testServer } from '../feeds/test-server.ts';
import { followFeed, previewApi } from './follow.ts';
import { createUser, testDb } from './test-db.ts';

let posts: Array<{ slug: string; headline: string; at: string }>;
let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
	server = await testServer({
		'/api/posts': (_req, res) =>
			res
				.writeHead(200, { 'content-type': 'application/json' })
				.end(JSON.stringify({ result: { posts } })),
		'/api/html': (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<html>')
	});
});
afterAll(() => server.close());

const options = {
	dispatcher: unrestrictedDispatcher(),
	pool: new HostPool({ hostSpacingMs: 0 }),
	timeoutMs: 2_000,
	pageImages: false
};
const mapping = {
	items: '$.result.posts',
	fields: { id: '$.slug', title: '$.headline', url: '$.slug', date: '$.at' }
};

let db: Db;
let alice: string;
let bob: string;
beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	posts = [
		{ slug: 'https://site.test/a', headline: 'First', at: '2026-11-19T08:00:00Z' },
		{ slug: 'https://site.test/b', headline: 'Second', at: '2026-11-20T08:00:00Z' }
	];
});

describe('following a JSON API', () => {
	it('previews what the mapping finds, without keeping anything', async () => {
		const preview = await previewApi(
			db,
			alice,
			{ url: server.url('/api/posts'), mapping },
			options
		);
		expect(preview).toMatchObject({
			itemCount: 2,
			subscriptionId: null,
			items: [
				{ title: 'Second', url: 'https://site.test/b' },
				{ title: 'First', url: 'https://site.test/a' }
			]
		});
		expect(preview.url).toMatch(/#hotaru-mapping=/);
		expect(db.select().from(sources).all()).toEqual([]);
	});

	it('follows it, stores the mapping and fetches new items later', async () => {
		const result = await followFeed(db, alice, { url: server.url('/api/posts'), mapping }, options);
		expect(result.subscription.type).toBe('api');
		expect(result.refresh).toMatchObject({ outcome: 'updated', newItems: 2 });
		const source = db.select().from(sources).get()!;
		expect(source.config).toEqual({
			mapping: { items: '$.result.posts', fields: mapping.fields }
		});

		posts.push({ slug: 'https://site.test/c', headline: 'Third', at: '2026-11-21T08:00:00Z' });
		expect(await refreshSource(db, source.id, options)).toMatchObject({ newItems: 1 });
		expect(
			db
				.select()
				.from(items)
				.all()
				.map((i) => i.title)
				.sort()
		).toEqual(['First', 'Second', 'Third']);
	});

	it('shares a source for the same mapping, and not for another', async () => {
		await followFeed(db, alice, { url: server.url('/api/posts'), mapping }, options);
		const same = await followFeed(db, bob, { url: server.url('/api/posts'), mapping }, options);
		expect(same.refresh).toBeUndefined();
		expect(db.select().from(userItems).where(eq(userItems.userId, bob)).all()).toHaveLength(2);

		await followFeed(
			db,
			bob,
			{ url: server.url('/api/posts'), mapping: { ...mapping, fields: { title: '$.slug' } } },
			options
		);
		expect(db.select().from(sources).all()).toHaveLength(2);
	});

	it('says what is wrong with a mapping that finds nothing, and keeps nothing', async () => {
		await expect(
			followFeed(
				db,
				alice,
				{ url: server.url('/api/posts'), mapping: { items: '$.posts', fields: { title: '$.t' } } },
				options
			)
		).rejects.toMatchObject({ kind: 'mapping', message: expect.stringContaining('$.posts') });
		await expect(
			previewApi(db, alice, { url: server.url('/api/html'), mapping }, options)
		).rejects.toMatchObject({ kind: 'parse' });
		expect(db.select().from(sources).all()).toEqual([]);
	});
});
