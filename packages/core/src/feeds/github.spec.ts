import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, sources, userItems } from '../db/schema.ts';
import { discoverForUser, followFeed } from '../services/follow.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { githubRepoOf, githubSourceUrl } from './github.ts';
import { unrestrictedDispatcher } from './http.ts';
import { HostPool } from './pool.ts';
import { refreshSource } from './refresh.ts';
import { testServer } from './test-server.ts';

describe('githubRepoOf', () => {
	it('finds the repository in github.com addresses', () => {
		for (const input of [
			'https://github.com/sveltejs/kit',
			'github.com/sveltejs/kit/',
			'https://www.github.com/sveltejs/kit/releases',
			'https://github.com/sveltejs/kit/blob/main/README.md',
			'https://github.com/sveltejs/kit.git'
		]) {
			expect(githubRepoOf(input), input).toEqual({ owner: 'sveltejs', repo: 'kit' });
		}
	});

	it('takes owner/repo only when asked', () => {
		expect(githubRepoOf('sveltejs/kit')).toBeUndefined();
		expect(githubRepoOf('sveltejs/kit', { shorthand: true })).toEqual({
			owner: 'sveltejs',
			repo: 'kit'
		});
		// A host with a path isn't a repository.
		expect(githubRepoOf('example.com/feed', { shorthand: true })).toBeUndefined();
	});

	it('ignores other hosts and GitHub’s own pages', () => {
		for (const input of [
			'https://gitlab.com/a/b',
			'https://github.com/sveltejs',
			'https://github.com/orgs/sveltejs',
			'https://github.com/topics/svelte',
			'https://github.com/settings/tokens'
		]) {
			expect(githubRepoOf(input), input).toBeUndefined();
		}
	});

	it('writes one source URL per repository, whatever the case', () => {
		expect(githubSourceUrl({ owner: 'SvelteJS', repo: 'Kit' })).toBe(
			'https://github.com/sveltejs/kit'
		);
	});
});

interface Release {
	id: number;
	tag: string;
	name?: string;
	date: string;
	prerelease?: boolean;
	draft?: boolean;
}

let releases: Release[] = [];
let lastAuth: string | undefined;
let server: Awaited<ReturnType<typeof testServer>>;

beforeAll(async () => {
	server = await testServer({
		'/repos/SvelteJS/Kit/releases': (req, res) => {
			lastAuth = req.headers.authorization;
			res.writeHead(200, { 'content-type': 'application/json', etag: `"${releases.length}"` }).end(
				JSON.stringify(
					[...releases].reverse().map((r) => ({
						id: r.id,
						html_url: `https://github.com/SvelteJS/Kit/releases/tag/${r.tag}`,
						tag_name: r.tag,
						name: r.name ?? null,
						body_html: `<h2>What’s changed</h2><p>Notes for ${r.tag}</p>`,
						draft: r.draft ?? false,
						prerelease: r.prerelease ?? false,
						published_at: r.date,
						author: { login: 'octocat' }
					}))
				)
			);
		},
		'/repos/sveltejs/kit/releases': (_req, res) =>
			res.writeHead(301, { location: '/repos/SvelteJS/Kit/releases' }).end(),
		'/repos/nobody/nothing/releases': (_req, res) => res.writeHead(404).end('{}')
	});
});
afterAll(() => server.close());

const options = () => ({
	dispatcher: unrestrictedDispatcher(),
	pool: new HostPool({ hostSpacingMs: 0 }),
	timeoutMs: 2_000,
	pageImages: false,
	github: { apiBase: server.url(''), token: 'test-token' }
});

let db: Db;
let alice: string;
let bob: string;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	releases = [
		{ id: 1, tag: 'v1.0.0', date: '2026-10-01T10:00:00Z' },
		{ id: 2, tag: 'v1.1.0', name: 'Kit 1.1', date: '2026-11-01T10:00:00Z' },
		{ id: 3, tag: 'v2.0.0-next.1', date: '2026-11-10T10:00:00Z', prerelease: true },
		{ id: 4, tag: 'v2.0.0', date: '2026-11-12T10:00:00Z', draft: true }
	];
});

const streamTitles = (userId: string) =>
	db
		.select({ title: items.title })
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.where(eq(userItems.userId, userId))
		.all()
		.map((r) => r.title);

describe('GitHub releases', () => {
	it('follows a repository: its latest published release is the one card', async () => {
		const result = await followFeed(
			db,
			alice,
			{ url: 'sveltejs/kit', type: 'github', tags: ['Dev'] },
			options()
		);
		expect(result.subscription).toMatchObject({
			type: 'github',
			url: 'https://github.com/sveltejs/kit',
			title: 'SvelteJS/Kit',
			siteUrl: 'https://github.com/SvelteJS/Kit'
		});
		expect(result.refresh).toMatchObject({ outcome: 'updated', newItems: 1 });
		expect(streamTitles(alice)).toEqual(['Kit 1.1']);
		const item = db.select().from(items).get()!;
		expect(item).toMatchObject({
			guid: 'github-release:2',
			url: 'https://github.com/SvelteJS/Kit/releases/tag/v1.1.0',
			author: 'octocat'
		});
		expect(item.content).toContain('Notes for v1.1.0');
		expect(lastAuth).toBe('Bearer test-token');
	});

	it('is found by pasting the repository’s address', async () => {
		const feeds = await discoverForUser(
			db,
			alice,
			'https://github.com/sveltejs/kit/releases',
			options()
		);
		expect(feeds).toEqual([
			expect.objectContaining({
				url: 'https://github.com/sveltejs/kit',
				type: 'github',
				format: 'github',
				itemCount: 2,
				subscriptionId: null
			})
		]);
		// Following that address makes a GitHub source too.
		const result = await followFeed(db, alice, { url: feeds[0]!.url }, options());
		expect(result.subscription.type).toBe('github');
	});

	it('replaces the card when a new release comes out, but keeps starred ones', async () => {
		const { subscription } = await followFeed(
			db,
			alice,
			{ url: 'https://github.com/sveltejs/kit' },
			options()
		);
		await followFeed(db, bob, { url: 'https://github.com/sveltejs/kit' }, options());
		const first = db.select().from(items).get()!;
		db.update(userItems)
			.set({ starredAt: new Date() })
			.where(and(eq(userItems.userId, bob), eq(userItems.itemId, first.id)))
			.run();

		releases.push({ id: 5, tag: 'v1.2.0', date: '2026-11-15T10:00:00Z' });
		const refresh = await refreshSource(db, subscription.sourceId, options());
		expect(refresh).toMatchObject({ outcome: 'updated', newItems: 1 });
		expect(streamTitles(alice)).toEqual(['Kit v1.2.0']);
		expect(streamTitles(bob).sort()).toEqual(['Kit 1.1', 'Kit v1.2.0']);
		// The old release's row stays: the posting history and Bob's star need it.
		expect(db.select().from(items).all()).toHaveLength(2);
	});

	it('gives a new subscriber only the latest release', async () => {
		await followFeed(db, alice, { url: 'https://github.com/sveltejs/kit' }, options());
		releases.push({ id: 5, tag: 'v1.2.0', date: '2026-11-15T10:00:00Z' });
		const source = db.select().from(sources).get()!;
		await refreshSource(db, source.id, options());
		await followFeed(db, bob, { url: 'https://github.com/sveltejs/kit' }, options());
		expect(streamTitles(bob)).toEqual(['Kit v1.2.0']);
	});

	it('takes pre-releases when the source says so', async () => {
		const { subscription } = await followFeed(
			db,
			alice,
			{ url: 'https://github.com/sveltejs/kit' },
			options()
		);
		db.update(sources)
			.set({ config: { prereleases: true }, etag: null })
			.where(eq(sources.id, subscription.sourceId))
			.run();
		await refreshSource(db, subscription.sourceId, options());
		expect(streamTitles(alice)).toEqual(['Kit v2.0.0-next.1']);
	});

	it('refuses a repository that doesn’t exist, and keeps nothing', async () => {
		await expect(
			followFeed(db, alice, { url: 'nobody/nothing', type: 'github' }, options())
		).rejects.toMatchObject({ kind: 'http', httpStatus: 404 });
		expect(db.select().from(sources).all()).toEqual([]);
	});

	it('refuses an address that isn’t a repository', async () => {
		await expect(
			followFeed(db, alice, { url: 'https://example.com/x', type: 'github' }, options())
		).rejects.toThrow(/GitHub repository/);
	});
});
