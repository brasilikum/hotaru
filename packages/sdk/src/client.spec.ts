import { describe, expect, it } from 'vitest';
import { createClient, HotaruApiError } from './client.ts';
import { itemPatchRequest } from './schemas.ts';

const respond = (status: number, body: unknown) => {
	const calls: { url: string; headers: Record<string, string> }[] = [];
	const fetch = (async (url: string, init?: RequestInit) => {
		calls.push({ url, headers: init?.headers as Record<string, string> });
		return new Response(JSON.stringify(body), { status });
	}) as typeof globalThis.fetch;
	return { fetch, calls };
};

describe('createClient', () => {
	it('returns a validated health response and sends the token', async () => {
		const { fetch, calls } = respond(200, { status: 'ok', startedAt: '2026-11-12T16:00:00.000Z' });
		const client = createClient({ baseUrl: 'http://localhost:5173/', token: 'hotaru_x', fetch });
		await expect(client.health()).resolves.toEqual({
			status: 'ok',
			startedAt: '2026-11-12T16:00:00.000Z'
		});
		expect(calls[0]?.url).toBe('http://localhost:5173/health');
		expect(calls[0]?.headers.authorization).toBe('Bearer hotaru_x');
	});

	it('accepts an unhealthy server as an answer', async () => {
		const { fetch } = respond(503, { status: 'error' });
		await expect(createClient({ baseUrl: 'http://x', fetch }).health()).resolves.toEqual({
			status: 'error'
		});
	});

	it('rejects unexpected statuses and invalid bodies', async () => {
		await expect(
			createClient({ baseUrl: 'http://x', ...respond(404, {}) }).health()
		).rejects.toBeInstanceOf(HotaruApiError);
		await expect(
			createClient({ baseUrl: 'http://x', ...respond(200, { status: 'maybe' }) }).health()
		).rejects.toThrow();
	});
});

describe('me', () => {
	it('returns the token’s user and throws on 401', async () => {
		const body = {
			user: { id: 'u1', name: 'Ada', email: 'ada@x.test', username: 'ada', role: 'admin' },
			auth: { method: 'token', scope: 'read' }
		};
		const { fetch, calls } = respond(200, body);
		await expect(createClient({ baseUrl: 'http://x', token: 't', fetch }).me()).resolves.toEqual(
			body
		);
		expect(calls[0]?.url).toBe('http://x/api/v1/me');
		await expect(
			createClient({ baseUrl: 'http://x', ...respond(401, { error: 'unauthorized' }) }).me()
		).rejects.toMatchObject({ status: 401 });
	});
});

describe('OPML', () => {
	const job = {
		id: 'j1',
		status: 'fetching',
		startedAt: '2026-11-12T16:00:00.000Z',
		feeds: 2,
		added: 2,
		skipped: 0,
		invalid: [],
		fetch: { total: 2, done: 0, ok: 0, newItems: 0, failed: [] }
	};

	it('imports a file with options and returns the job', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			return new Response(JSON.stringify(job), { status: 202 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', token: 't', fetch });
		await expect(client.importOpml('<opml/>', { keepTags: false })).resolves.toEqual(job);
		expect(calls[0]?.url).toBe('http://x/api/v1/opml?tags=false');
		expect(calls[0]?.init).toMatchObject({ method: 'POST', body: '<opml/>' });
		expect((calls[0]?.init?.headers as Record<string, string>)['content-type']).toBe('text/x-opml');
	});

	it('exports the OPML text and reports errors with the server message', async () => {
		const ok = (async () => new Response('<opml version="2.0"/>')) as typeof globalThis.fetch;
		await expect(createClient({ baseUrl: 'http://x', fetch: ok }).exportOpml()).resolves.toBe(
			'<opml version="2.0"/>'
		);
		const bad = (async () =>
			new Response(JSON.stringify({ message: 'This file is not an OPML file.' }), {
				status: 400
			})) as typeof globalThis.fetch;
		await expect(createClient({ baseUrl: 'http://x', fetch: bad }).importOpml('x')).rejects.toThrow(
			'POST /api/v1/opml failed with HTTP 400: This file is not an OPML file.'
		);
	});
});

describe('sources', () => {
	it('lists subscriptions and refreshes a source', async () => {
		const subscription = {
			id: 's1',
			sourceId: 'src1',
			type: 'rss',
			url: 'https://a.test/feed',
			siteUrl: null,
			title: 'A',
			customTitle: null,
			sourceTitle: 'A',
			paused: false,
			weight: 1,
			alwaysShow: false,
			fullArticle: false,
			notify: false,
			status: 'ok',
			tags: [],
			lastItemAt: null,
			lastFetchedAt: '2026-11-12T12:00:00.000Z',
			nextFetchAt: '2026-11-12T20:00:00.000Z',
			fetchIntervalSeconds: 28800,
			consecutiveFailures: 0,
			lastError: null
		};
		const { fetch } = respond(200, { subscriptions: [subscription] });
		await expect(createClient({ baseUrl: 'http://x', fetch }).subscriptions()).resolves.toEqual({
			subscriptions: [subscription]
		});

		const result = {
			sourceId: 'src1',
			url: 'https://a.test/feed',
			outcome: 'updated',
			newItems: 2,
			feedItems: 10,
			durationMs: 120
		};
		const calls: { url: string; init?: RequestInit }[] = [];
		const post = (async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			return new Response(JSON.stringify(result));
		}) as typeof globalThis.fetch;
		await expect(
			createClient({ baseUrl: 'http://x', fetch: post }).refreshSource('src1')
		).resolves.toEqual(result);
		expect(calls[0]).toMatchObject({
			url: 'http://x/api/v1/sources/src1/refresh',
			init: { method: 'POST' }
		});
	});

	it('finds, follows, edits and unfollows sources', async () => {
		const subscription = {
			id: 's1',
			sourceId: 'src1',
			type: 'rss',
			url: 'https://a.test/feed',
			siteUrl: 'https://a.test/',
			title: 'Mine',
			customTitle: 'Mine',
			sourceTitle: 'A',
			paused: true,
			weight: 1,
			alwaysShow: false,
			fullArticle: false,
			notify: false,
			status: 'ok',
			tags: ['News'],
			lastItemAt: null,
			lastFetchedAt: null,
			nextFetchAt: null,
			fetchIntervalSeconds: null,
			consecutiveFailures: 0,
			lastError: null
		};
		const answers: Response[] = [
			Response.json({
				feeds: [
					{
						url: 'https://a.test/feed',
						type: 'rss',
						format: 'atom',
						title: 'A',
						itemCount: 3,
						subscriptionId: null
					}
				]
			}),
			Response.json({ subscription, created: true }, { status: 201 }),
			Response.json({ subscription }),
			new Response(null, { status: 204 }),
			Response.json({ message: 'No feed found at b.test.' }, { status: 422 })
		];
		const calls: { url: string; method?: string; body?: unknown }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url, method: init?.method, body: JSON.parse(String(init?.body ?? 'null')) });
			return answers.shift()!;
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });

		const { feeds } = await client.discover('a.test');
		expect(feeds[0]).toMatchObject({ url: 'https://a.test/feed', subscriptionId: null });
		await expect(
			client.subscribe({ url: feeds[0]!.url, title: 'Mine', tags: ['News'] })
		).resolves.toMatchObject({ created: true, subscription: { id: 's1' } });
		await expect(client.updateSubscription('s1', { paused: true })).resolves.toMatchObject({
			paused: true
		});
		await expect(client.unsubscribe('s1')).resolves.toBeUndefined();
		await expect(client.discover('b.test')).rejects.toMatchObject({
			status: 422,
			message: expect.stringContaining('No feed found at b.test.')
		});

		expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
			['POST', 'http://x/api/v1/sources/discover', { url: 'a.test' }],
			[
				'POST',
				'http://x/api/v1/subscriptions',
				{ url: 'https://a.test/feed', title: 'Mine', tags: ['News'] }
			],
			['PATCH', 'http://x/api/v1/subscriptions/s1', { paused: true }],
			['DELETE', 'http://x/api/v1/subscriptions/s1', {}],
			['POST', 'http://x/api/v1/sources/discover', { url: 'b.test' }]
		]);
	});
});

describe('search', () => {
	it('sends the query and filters, and validates the results', async () => {
		const { fetch, calls } = respond(200, { results: [], nextOffset: null });
		const client = createClient({ baseUrl: 'http://x', fetch });
		await expect(
			client.search({ q: 'svelte "runes"', type: 'video', starred: true, offset: 30 })
		).resolves.toEqual({ results: [], nextOffset: null });
		const url = new URL(calls[0]!.url);
		expect(url.pathname).toBe('/api/v1/search');
		expect(Object.fromEntries(url.searchParams)).toEqual({
			q: 'svelte "runes"',
			type: 'video',
			starred: 'true',
			offset: '30'
		});
	});
});

describe('Raindrop', () => {
	const save = {
		status: 'saved',
		collectionId: 12,
		tags: ['ai'],
		remoteId: '1000',
		error: null,
		attempts: 1,
		nextAttemptAt: null,
		savedAt: '2026-11-13T12:00:00.000Z',
		updatedAt: '2026-11-13T12:00:00.000Z'
	};

	it('saves an item with collection and tags', async () => {
		const sent: { url: string; method?: string; body?: unknown }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) });
			return new Response(JSON.stringify({ save }), { status: 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		await expect(client.saveToRaindrop('a/b', { collectionId: 12, tags: ['ai'] })).resolves.toEqual(
			{ save }
		);
		expect(sent[0]).toEqual({
			url: 'http://x/api/v1/items/a%2Fb/raindrop',
			method: 'POST',
			body: { collectionId: 12, tags: ['ai'] }
		});
	});

	it('reports a failed save with Raindrop’s reason', async () => {
		const { fetch } = respond(502, {
			error: 'save_failed',
			message: 'Raindrop had a problem (HTTP 503).',
			save: { ...save, status: 'failed' }
		});
		const client = createClient({ baseUrl: 'http://x', fetch });
		const failure = await client.saveToRaindrop('a').catch((e: unknown) => e);
		expect(failure).toBeInstanceOf(HotaruApiError);
		expect(failure).toMatchObject({ status: 502, detail: 'Raindrop had a problem (HTTP 503).' });
	});

	it('reads the connection and the choices', async () => {
		const connection = respond(200, { connected: false });
		await expect(
			createClient({ baseUrl: 'http://x', fetch: connection.fetch }).raindrop()
		).resolves.toEqual({ connected: false });

		const choices = {
			collections: [{ id: -1, title: 'Unsorted', parentId: null, count: 0 }],
			tags: [{ name: 'ai', count: 3 }]
		};
		const { fetch, calls } = respond(200, choices);
		await expect(createClient({ baseUrl: 'http://x', fetch }).raindropChoices()).resolves.toEqual(
			choices
		);
		expect(calls[0]!.url).toBe('http://x/api/v1/integrations/raindrop/choices');
	});
});

describe('tags', () => {
	it('lists, creates, renames, merges and deletes tags', async () => {
		const news = { id: 't1', name: 'News', sourceCount: 2 };
		const answers: Response[] = [
			Response.json({ tags: [news] }),
			Response.json({ tag: { id: 't2', name: 'Later', sourceCount: 1 } }, { status: 201 }),
			Response.json(
				{ error: 'conflict', message: 'You already have a tag “News”.', conflict: news },
				{ status: 409 }
			),
			Response.json({ tag: { ...news, name: 'news', sourceCount: 3 } }),
			Response.json({ tag: { id: 't1', name: 'Web', sourceCount: 4 } }),
			new Response(null, { status: 204 })
		];
		const calls: { url: string; method?: string; body?: unknown }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url, method: init?.method, body: JSON.parse(String(init?.body ?? 'null')) });
			return answers.shift()!;
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });

		await expect(client.tags()).resolves.toEqual([news]);
		await expect(
			client.createTag({ name: 'Later', subscriptionIds: ['s1'] })
		).resolves.toMatchObject({ name: 'Later' });
		await expect(client.renameTag('t2', 'news')).rejects.toMatchObject({
			status: 409,
			detail: 'You already have a tag “News”.'
		});
		await expect(client.renameTag('t2', 'news', { merge: true })).resolves.toMatchObject({
			sourceCount: 3
		});
		await expect(client.mergeTags(['t1', 't3'], 'Web')).resolves.toMatchObject({ name: 'Web' });
		await expect(client.deleteTag('t1')).resolves.toBeUndefined();

		expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
			['GET', 'http://x/api/v1/tags', null],
			['POST', 'http://x/api/v1/tags', { name: 'Later', subscriptionIds: ['s1'] }],
			['PATCH', 'http://x/api/v1/tags/t2', { name: 'news' }],
			['PATCH', 'http://x/api/v1/tags/t2', { name: 'news', merge: true }],
			['POST', 'http://x/api/v1/tags/merge', { tagIds: ['t1', 't3'], name: 'Web' }],
			['DELETE', 'http://x/api/v1/tags/t1', {}]
		]);
	});
});

describe('stream scores (SI-541)', () => {
	it('sends the score sort and bounds, and marks all read without a cursor', async () => {
		const calls: { url: string; body?: unknown }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
			const body = url.includes('/stream/read')
				? { updated: 2 }
				: url.includes('/stream/new')
					? { count: 1 }
					: { items: [], nextCursor: null, unreadCount: 0 };
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });

		await client.stream({ sort: 'signal', minSignal: 0.5, maxHype: 0.25, unread: true });
		await client.stream({ sort: 'newest', minFacts: 0 });
		await client.newItems(0, { minFacts: 0.75 });
		await client.markAllRead(null, 0, { maxHype: 0.5 });

		expect(calls.map((call) => call.url)).toEqual([
			'http://x/api/v1/stream?unread=true&sort=signal&minSignal=0.5&maxHype=0.25',
			'http://x/api/v1/stream?minFacts=0',
			'http://x/api/v1/stream/new?since=1970-01-01T00%3A00%3A00.000Z&minFacts=0.75',
			'http://x/api/v1/stream/read'
		]);
		expect(calls[3]?.body).toEqual({ arrivedBy: '1970-01-01T00:00:00.000Z', maxHype: 0.5 });
	});
});

describe('ranking (SI-542)', () => {
	it('asks for the For you order, keeps each item’s rank, and changes the factors', async () => {
		const calls: { method: string; url: string; body?: unknown }[] = [];
		const settings = {
			keywords: 2,
			source: 1,
			signal: 1,
			facts: 1,
			hype: 1,
			story: 1,
			halfLifeHours: 48
		};
		const rank = {
			total: 1,
			keywords: 1,
			source: 0,
			signal: 0.5,
			facts: 0,
			hype: 0,
			story: 0,
			freshness: -0.5
		};
		const item = {
			itemId: 'i1',
			title: 'T',
			url: null,
			author: null,
			excerpt: null,
			imageUrl: null,
			screenshot: false,
			media: null,
			publishedAt: '2026-11-15T10:00:00.000Z',
			undated: false,
			videoKind: null,
			wordCount: null,
			sourceId: 's1',
			sourceSiteUrl: null,
			sourceTitle: 'S',
			sourceType: 'rss',
			sourceWeight: 1,
			readAt: null,
			starredAt: null,
			vote: 0,
			voteReason: null,
			labels: [],
			labeledAt: null,
			raindropStatus: null,
			readwiseStatus: null,
			mymindStatus: null,
			gate: null,
			gateReason: null,
			worth: null,
			signal: null,
			facts: null,
			hype: null,
			alwaysShow: false,
			summary: null,
			keywords: [],
			storySize: 1,
			alsoCoveredBy: [],
			storySplit: false,
			rank
		};
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({
				method: init?.method ?? 'GET',
				url,
				body: init?.body ? JSON.parse(init.body as string) : undefined
			});
			const body = url.includes('/ranking')
				? settings
				: { items: [item], nextCursor: null, unreadCount: 1 };
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });

		const page = await client.stream({ sort: 'foryou', unread: true });
		expect(page.items[0]?.rank).toEqual(rank);
		expect(await client.rankingSettings()).toEqual(settings);
		await client.setRankingSettings({ keywords: 2, halfLifeHours: 48 });

		expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
			'GET http://x/api/v1/stream?unread=true&sort=foryou',
			'GET http://x/api/v1/ranking',
			'PUT http://x/api/v1/ranking'
		]);
		expect(calls[2]?.body).toEqual({ keywords: 2, halfLifeHours: 48 });
	});
});

describe('votes (SI-544)', () => {
	it('takes a vote, a reason with a downvote, and nothing that makes no sense', () => {
		expect(itemPatchRequest.safeParse({ vote: 1 }).success).toBe(true);
		expect(itemPatchRequest.safeParse({ vote: -1, voteReason: 'clickbait' }).success).toBe(true);
		expect(itemPatchRequest.safeParse({ voteReason: 'topic' }).success).toBe(true);
		expect(itemPatchRequest.safeParse({ voteReason: null }).success).toBe(true);
		expect(itemPatchRequest.safeParse({ vote: 2 }).success).toBe(false);
		expect(itemPatchRequest.safeParse({ vote: 1, voteReason: 'topic' }).success).toBe(false);
		expect(itemPatchRequest.safeParse({ vote: -1, voteReason: 'boring' }).success).toBe(false);
		expect(itemPatchRequest.safeParse({}).success).toBe(false);
	});
});

describe('stories (SI-540)', () => {
	it('splits an item from its story and puts it back', () => {
		expect(itemPatchRequest.safeParse({ storySplit: true }).success).toBe(true);
		expect(itemPatchRequest.safeParse({ storySplit: false }).success).toBe(true);
		expect(itemPatchRequest.safeParse({ storySplit: 'yes' }).success).toBe(false);
	});
});

describe('labels (SI-545)', () => {
	it('takes up to three known labels, and an empty list', () => {
		expect(itemPatchRequest.safeParse({ labels: ['signal', 'hype'] }).success).toBe(true);
		expect(itemPatchRequest.safeParse({ labels: [] }).success).toBe(true);
		expect(itemPatchRequest.safeParse({ labels: ['boring'] }).success).toBe(false);
	});

	it('asks for the disagreements, with a cursor', async () => {
		const urls: string[] = [];
		const body = {
			agreement: {
				labeled: 0,
				overall: { total: 0, agree: 0, rate: null },
				byLabel: {
					signal: { total: 0, agree: 0, rate: null },
					facts: { total: 0, agree: 0, rate: null },
					hype: { total: 0, agree: 0, rate: null }
				}
			},
			disagreements: [],
			nextCursor: null
		};
		const fetch = (async (url: string) => {
			urls.push(url);
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		expect(await client.labels()).toEqual(body);
		await client.labels({ cursor: '1_a', limit: 10 });
		expect(urls).toEqual(['http://x/api/v1/labels', 'http://x/api/v1/labels?cursor=1_a&limit=10']);
	});
});

describe('taste (SI-546)', () => {
	it('reads the overview, reviews now, and decides a change', async () => {
		const calls: { method: string; url: string; body?: unknown }[] = [];
		const change = {
			id: 'c1',
			reviewId: 'r1',
			kind: 'keyword',
			targetId: 'k1',
			name: 'Svelte',
			fromWeight: 0,
			toWeight: 10,
			votes: 2,
			status: 'undone',
			text: 'Svelte 0 → +10',
			createdAt: '2026-11-15T10:00:00.000Z',
			decidedAt: '2026-11-15T11:00:00.000Z'
		};
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({
				method: init?.method ?? 'GET',
				url,
				body: init?.body ? JSON.parse(init.body as string) : undefined
			});
			const body = url.endsWith('/review') ? { review: null } : change;
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		expect(await client.runTasteReview()).toEqual({ review: null });
		expect(await client.decideTasteChange('c1', 'undo')).toEqual(change);
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			'POST http://x/api/v1/taste/review',
			'POST http://x/api/v1/taste/changes/c1'
		]);
		expect(calls[1]?.body).toEqual({ action: 'undo' });
	});
});

describe('filters (SI-554)', () => {
	it('creates, previews, changes and deletes a rule', async () => {
		const calls: { method: string; url: string; body?: unknown }[] = [];
		const rule = {
			id: 'f1',
			name: 'Mute “election” anywhere',
			description: '“election” anywhere',
			conditions: [{ type: 'text', field: 'any', value: 'election' }],
			enabled: true,
			expiresAt: '2026-11-22T10:00:00.000Z',
			status: 'active',
			mutedCount: 23,
			createdAt: '2026-11-15T10:00:00.000Z',
			updatedAt: '2026-11-15T10:00:00.000Z'
		};
		const fetch = (async (url: string, init?: RequestInit) => {
			const method = init?.method ?? 'GET';
			calls.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : undefined });
			if (method === 'DELETE') return new Response(null, { status: 204 });
			if (url.endsWith('/preview'))
				return new Response(JSON.stringify({ count: 23, items: [] }), { status: 200 });
			if (method === 'GET') return new Response(JSON.stringify({ rules: [rule] }), { status: 200 });
			return new Response(JSON.stringify({ rule }), { status: method === 'POST' ? 201 : 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		const conditions = [{ type: 'text' as const, field: 'any' as const, value: 'election' }];

		expect(await client.previewFilter({ conditions })).toEqual({ count: 23, items: [] });
		expect(await client.createFilter({ conditions, expiresAt: rule.expiresAt })).toEqual(rule);
		expect(await client.filters()).toEqual([rule]);
		expect(await client.updateFilter('f1', { enabled: false })).toEqual(rule);
		await client.deleteFilter('f1');
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			'POST http://x/api/v1/filters/preview',
			'POST http://x/api/v1/filters',
			'GET http://x/api/v1/filters',
			'PATCH http://x/api/v1/filters/f1',
			'DELETE http://x/api/v1/filters/f1'
		]);
		expect(calls[3]?.body).toEqual({ enabled: false });
	});
});

describe('rules', () => {
	it('creates, previews, changes and deletes a rule', async () => {
		const calls: { method: string; url: string; body?: unknown }[] = [];
		const rule = {
			id: 'r1',
			name: 'Star: “svelte” in the title',
			description: '“svelte” in the title',
			conditions: [{ type: 'text', field: 'title', value: 'svelte' }],
			actions: [{ type: 'star' }, { type: 'raindrop', collectionId: 12, tags: ['svelte'] }],
			actionsDescription: 'star and save to Raindrop',
			enabled: true,
			status: 'active',
			appliedCount: 4,
			lastAppliedAt: '2026-11-16T10:00:00.000Z',
			warnings: [],
			createdAt: '2026-11-15T10:00:00.000Z',
			updatedAt: '2026-11-15T10:00:00.000Z'
		};
		const fetch = (async (url: string, init?: RequestInit) => {
			const method = init?.method ?? 'GET';
			calls.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : undefined });
			if (method === 'DELETE') return new Response(null, { status: 204 });
			if (url.endsWith('/preview'))
				return new Response(JSON.stringify({ count: 3, items: [] }), { status: 200 });
			if (method === 'GET') return new Response(JSON.stringify({ rules: [rule] }), { status: 200 });
			return new Response(JSON.stringify({ rule }), { status: method === 'POST' ? 201 : 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		const conditions = [{ type: 'text' as const, field: 'title' as const, value: 'svelte' }];

		expect(await client.previewActionRule({ conditions })).toEqual({ count: 3, items: [] });
		expect(await client.createActionRule({ conditions, actions: [{ type: 'star' }] })).toEqual(
			rule
		);
		expect(await client.actionRules()).toEqual([rule]);
		expect(await client.updateActionRule('r1', { enabled: false })).toEqual(rule);
		await client.deleteActionRule('r1');
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			'POST http://x/api/v1/rules/preview',
			'POST http://x/api/v1/rules',
			'GET http://x/api/v1/rules',
			'PATCH http://x/api/v1/rules/r1',
			'DELETE http://x/api/v1/rules/r1'
		]);
		expect(calls[1]?.body).toEqual({ conditions, actions: [{ type: 'star' }] });
	});
});

describe('chat (SI-547)', () => {
	it('reads the chat and sends a message', async () => {
		const calls: { method: string; url: string; body?: unknown }[] = [];
		const view = {
			messages: [{ id: 9, role: 'user', text: 'Hi', at: '2026-11-15T10:00:00.000Z' }],
			busy: true,
			pending: 'Hel',
			failure: null,
			actions: []
		};
		const fetch = (async (url: string, init?: RequestInit) => {
			const method = init?.method ?? 'GET';
			calls.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : undefined });
			return method === 'POST'
				? new Response(JSON.stringify({ submissionId: 12 }), { status: 202 })
				: new Response(JSON.stringify(view), { status: 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		expect(await client.sendChat('Hi', 'r1')).toEqual({ submissionId: 12 });
		expect(await client.chat()).toEqual(view);
		expect(calls[0]).toEqual({
			method: 'POST',
			url: 'http://x/api/v1/chat',
			body: { text: 'Hi', requestId: 'r1' }
		});
		// Items sent along (SI-550).
		await client.sendChat('Why?', 'r2', ['item-1']);
		expect(calls.at(-1)!.body).toEqual({ text: 'Why?', requestId: 'r2', itemIds: ['item-1'] });
	});
});

describe('agent tools (SI-549)', () => {
	it('lists the tools and actions, and decides a pending change', async () => {
		const action = {
			id: 'a1',
			tool: 'delete_keyword',
			args: { name: 'Crypto' },
			summary: 'Deleted the keyword Crypto',
			status: 'applied',
			undoable: true,
			error: null,
			createdAt: '2026-11-15T10:00:00.000Z',
			decidedAt: '2026-11-15T10:01:00.000Z',
			undoneAt: null
		};
		const calls: { method: string; url: string; body?: unknown }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			const method = init?.method ?? 'GET';
			calls.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : undefined });
			if (url.endsWith('/tools'))
				return Response.json({
					tools: [{ name: 'delete_keyword', description: 'Delete a keyword.', kind: 'destructive' }]
				});
			if (method === 'POST') return Response.json(action);
			return Response.json({ actions: [action] });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		expect(await client.agentTools()).toHaveLength(1);
		expect(await client.agentActions('pending')).toEqual([action]);
		expect(await client.decideAgentAction('a1', 'confirm')).toEqual(action);
		expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
			['GET', 'http://x/api/v1/agent/tools', undefined],
			['GET', 'http://x/api/v1/agent/actions?status=pending', undefined],
			['POST', 'http://x/api/v1/agent/actions/a1', { action: 'confirm' }]
		]);
	});
});

describe('views (SI-548)', () => {
	const spec = {
		title: 'Top Signal about AI',
		blocks: [{ type: 'card_list', about: 'AI', since_days: 7, sort: 'signal' }]
	};
	const saved = {
		id: 'v1',
		title: 'Top Signal about AI',
		spec,
		problems: [],
		createdAt: '2026-11-15T10:00:00.000Z',
		updatedAt: '2026-11-15T10:00:00.000Z'
	};
	const resolved = {
		title: 'Top Signal about AI',
		blocks: [{ type: 'card_list', title: null, error: null, items: [], matched: { search: 'AI' } }]
	};

	it('resolves, pins, lists, renames and unpins views', async () => {
		const calls: [string, string, unknown][] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			const method = init?.method ?? 'GET';
			calls.push([method, url, init?.body ? JSON.parse(init.body as string) : undefined]);
			if (url.endsWith('/resolve')) return Response.json({ view: resolved });
			if (method === 'DELETE') return new Response(null, { status: 204 });
			if (method === 'POST') return Response.json({ view: saved }, { status: 201 });
			if (method === 'PATCH') return Response.json({ view: { ...saved, title: 'AI' } });
			if (url.endsWith('/v1')) return Response.json({ view: saved, resolved });
			return Response.json({ views: [saved] });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		expect(await client.resolveView(spec)).toEqual(resolved);
		expect(await client.saveView(spec)).toEqual(saved);
		expect(await client.savedViews()).toEqual([saved]);
		expect(await client.savedView('v1')).toEqual({ view: saved, resolved });
		expect((await client.updateView('v1', { title: 'AI' })).title).toBe('AI');
		await client.deleteView('v1');
		expect(calls.map(([method, url]) => `${method} ${url}`)).toEqual([
			'POST http://x/api/v1/views/resolve',
			'POST http://x/api/v1/views',
			'GET http://x/api/v1/views',
			'GET http://x/api/v1/views/v1',
			'PATCH http://x/api/v1/views/v1',
			'DELETE http://x/api/v1/views/v1'
		]);
	});

	it('reads the view a chat message showed', async () => {
		const fetch = (async () =>
			Response.json({
				messages: [
					{
						id: 3,
						role: 'tool',
						tool: 'show_view',
						text: 'Showing',
						at: '2026-11-15T10:00:00.000Z',
						view: spec
					}
				],
				busy: false,
				pending: null,
				failure: null,
				actions: []
			})) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		expect((await client.chat()).messages[0]!.view).toEqual(spec);
	});
});

describe('checks (SI-567)', () => {
	const check = {
		id: 'c1',
		name: 'Politics',
		icon: 'landmark',
		type: 'scale',
		question: 'Left or right?',
		low: 'Left',
		high: 'Right',
		levels: 5,
		options: null,
		scaleLabels: [
			'Clearly “Left”',
			'Mostly “Left”',
			'Balanced',
			'Mostly “Right”',
			'Clearly “Right”'
		],
		colors: 'sides',
		enabled: true,
		position: 0,
		createdAt: '2026-11-15T12:00:00.000Z',
		updatedAt: '2026-11-15T12:00:00.000Z'
	};

	it('lists, creates, changes, deletes and previews checks', async () => {
		const calls: { url: string; method?: string; body?: unknown }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({
				url,
				method: init?.method,
				body: init?.body ? JSON.parse(init.body as string) : undefined
			});
			if (init?.method === 'DELETE') return new Response(null, { status: 204 });
			const body = url.endsWith('/preview')
				? {
						check: { ...check, id: 'preview', enabled: undefined },
						items: [
							{
								itemId: 'i1',
								title: 'An op-ed',
								sourceTitle: 'Feed',
								publishedAt: '2026-11-15T11:00:00.000Z',
								answer: { checkId: 'preview', applies: 0.9, value: 0.25, choice: null }
							}
						],
						costUsd: 0.00004,
						model: 'typesafe/jev-1.14'
					}
				: url.endsWith('/checks') && (init?.method ?? 'GET') === 'GET'
					? { checks: [check] }
					: { check };
			return new Response(JSON.stringify(body), {
				status: init?.method === 'POST' && !url.endsWith('/preview') ? 201 : 200
			});
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		const input = {
			name: 'Politics',
			icon: 'landmark',
			type: 'scale',
			question: 'Left or right?',
			low: 'Left',
			high: 'Right'
		} as const;

		await expect(client.checks()).resolves.toEqual([check]);
		await expect(client.createCheck(input)).resolves.toEqual(check);
		await expect(client.updateCheck('c1', { enabled: false })).resolves.toEqual(check);
		await client.deleteCheck('c1');
		const preview = await client.previewCheck(input);
		expect(preview.items[0]?.answer).toEqual({
			checkId: 'preview',
			applies: 0.9,
			value: 0.25,
			choice: null
		});
		expect(preview.check.scaleLabels).toHaveLength(5);
		expect(calls.map((call) => `${call.method ?? 'GET'} ${call.url}`)).toEqual([
			'GET http://x/api/v1/checks',
			'POST http://x/api/v1/checks',
			'PATCH http://x/api/v1/checks/c1',
			'DELETE http://x/api/v1/checks/c1',
			'POST http://x/api/v1/checks/preview'
		]);
		expect(calls[2]?.body).toEqual({ enabled: false });
	});

	it('sends a check’s sort and bounds with the stream, the new items and mark all read', async () => {
		const calls: { url: string; body?: unknown }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
			const body = url.includes('/stream/read')
				? { updated: 1 }
				: url.includes('/stream/new')
					? { count: 1 }
					: { items: [], nextCursor: null, unreadCount: 0 };
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });

		await client.stream({ sort: 'check_low', check: 'c1', checkMin: 0.5 });
		await client.newItems(0, { check: 'c2', checkChoice: 1 });
		await client.markAllRead(null, 0, { check: 'c1', checkMax: 0.35 });

		expect(calls.map((call) => call.url)).toEqual([
			'http://x/api/v1/stream?sort=check_low&check=c1&checkMin=0.5',
			'http://x/api/v1/stream/new?since=1970-01-01T00%3A00%3A00.000Z&check=c2&checkChoice=1',
			'http://x/api/v1/stream/read'
		]);
		expect(calls[2]?.body).toEqual({
			arrivedBy: '1970-01-01T00:00:00.000Z',
			check: 'c1',
			checkMax: 0.35
		});
	});
});

describe('topics (SI-552)', () => {
	it('reads the topics, groups them when due, and filters the stream by one', async () => {
		const calls: { method: string; url: string; body?: unknown }[] = [];
		const topics = [
			{
				id: 't1',
				name: 'Art',
				itemCount: 5,
				keywords: [{ id: 'k1', name: 'Painting', itemCount: 3 }]
			}
		];
		const status = { groupedAt: '2026-11-15T10:00:00.000Z', ungrouped: 0, due: false };
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({
				method: init?.method ?? 'GET',
				url,
				body: init?.body ? JSON.parse(init.body as string) : undefined
			});
			const body = url.endsWith('/group')
				? { topics, status, grouped: false, costUsd: 0 }
				: url.endsWith('/topics')
					? { topics, status }
					: url.includes('/stream/read')
						? { updated: 1 }
						: url.includes('/stream/new')
							? { count: 0 }
							: { items: [], nextCursor: null, unreadCount: 0 };
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });

		expect(await client.topics()).toEqual({ topics, status });
		expect(await client.groupTopics({ ifDue: true })).toMatchObject({ grouped: false });
		await client.stream({ topic: 't1', unread: true });
		await client.newItems(0, { topic: 't1' });
		await client.markAllRead(null, 0, { topic: 't1' });

		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			'GET http://x/api/v1/topics',
			'POST http://x/api/v1/topics/group',
			'GET http://x/api/v1/stream?unread=true&topic=t1',
			'GET http://x/api/v1/stream/new?since=1970-01-01T00%3A00%3A00.000Z&topic=t1',
			'POST http://x/api/v1/stream/read'
		]);
		expect(calls[1]?.body).toEqual({ ifDue: true });
		expect(calls[4]?.body).toEqual({ arrivedBy: '1970-01-01T00:00:00.000Z', topic: 't1' });
	});
});

describe('stats', () => {
	const zeros = (n: number) => Array<number>(n).fill(0);
	const body = {
		days: 2,
		timeZone: 'Europe/Berlin',
		since: '2026-11-13T23:00:00.000Z',
		dates: ['2026-11-14', '2026-11-15'],
		sources: {
			total: 1,
			paused: 0,
			byStatus: { ok: 0, failing: 0, dead: 1, hibernating: 0 },
			dead: [
				{
					subscriptionId: 's1',
					title: 'Gone',
					url: 'https://gone.test/feed',
					siteUrl: 'https://gone.test/',
					status: 'dead',
					paused: false,
					lastItemAt: null,
					lastFetchedAt: '2026-11-15T10:00:00.000Z',
					consecutiveFailures: 12,
					lastError: 'HTTP 404'
				}
			],
			hibernating: [],
			failing: [],
			activity: []
		},
		reading: {
			arrived: [3, 4],
			opened: [1, 0],
			markedRead: [0, 2],
			starred: zeros(2),
			byHour: zeros(24),
			totals: { arrived: 7, opened: 1, markedRead: 2, starred: 0 }
		},
		topics: { top: [], rising: [], falling: [], topics: [] },
		system: {
			fetch: { active: 1, healthy: 0, rate: 0 },
			pipeline: { done: [3, 4], skipped: zeros(2), failed: zeros(2), waiting: 0 },
			costs: {
				perDay: [0.01, 0.02],
				budgetUsd: 10,
				spentUsd: 0.03,
				forecastUsd: 0.5,
				reached: false,
				monthStart: '2026-10-31T23:00:00.000Z',
				resetsAt: '2026-11-30T23:00:00.000Z'
			}
		}
	};

	it('returns the validated dashboard numbers', async () => {
		const { fetch, calls } = respond(200, body);
		await expect(createClient({ baseUrl: 'http://x', fetch }).stats()).resolves.toEqual(body);
		expect(calls[0]?.url).toBe('http://x/api/v1/stats');
	});

	it('sends the dead sources to remove and returns their titles', async () => {
		const sent: { url: string; method?: string; body?: unknown }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) });
			return new Response(JSON.stringify({ removed: ['Gone'] }), { status: 200 });
		}) as typeof globalThis.fetch;
		await expect(
			createClient({ baseUrl: 'http://x', fetch }).unsubscribeDead(['s1'])
		).resolves.toEqual(['Gone']);
		expect(sent).toEqual([
			{
				url: 'http://x/api/v1/subscriptions/unsubscribe-dead',
				method: 'POST',
				body: { subscriptionIds: ['s1'] }
			}
		]);
	});
});

describe('errors and uploads (SI-558)', () => {
	it('keeps the error body for errors that carry more than a message', async () => {
		const body = { error: 'conflict', message: 'Taken.', conflict: { id: 't2', name: 'News' } };
		const client = createClient({ baseUrl: 'http://x', ...respond(409, body) });
		await expect(client.renameTag('t1', 'news')).rejects.toMatchObject({
			status: 409,
			detail: 'Taken.',
			body
		});
	});

	it('names the OPML file in the query', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			return new Response('{}', { status: 400 });
		}) as typeof globalThis.fetch;
		const client = createClient({ baseUrl: 'http://x', fetch });
		await client.importOpml('<opml/>', { fileName: 'my feeds.opml' }).catch(() => {});
		expect(calls[0]?.url).toBe('http://x/api/v1/opml?name=my+feeds.opml');
		expect(calls[0]?.init?.body).toBe('<opml/>');
	});
});
