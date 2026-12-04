import { describe, expect, it } from 'vitest';
import { handleApi } from './api.ts';
import type { Feed } from './messages.ts';
import type { Settings } from './settings.ts';

const INSTANCE = 'https://hotaru.test';
const settings: Settings = { url: INSTANCE, token: 'hotaru_write', badge: false };

const feed = (url: string, over: Partial<Feed> = {}): Feed => ({
	url,
	type: 'rss',
	format: 'rss',
	title: 'A blog',
	itemCount: 3,
	newestItemAt: '2026-11-01T10:00:00.000Z',
	subscriptionId: null,
	...over
});

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ME = {
	user: { id: 'u1', name: 'Ada', email: 'ada@x.test', username: null, role: 'user' },
	auth: { method: 'token', scope: 'write' }
};

/** A fake Hotaru: answers by "METHOD path", records what was asked. */
function server(routes: Record<string, (body: unknown) => Response>) {
	const calls: { route: string; body: unknown; auth: string | null }[] = [];
	const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));
		const route = `${init?.method ?? 'GET'} ${url.pathname}`;
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		calls.push({ route, body, auth: new Headers(init?.headers).get('authorization') });
		const answer = routes[route];
		if (!answer) return json(404, { message: 'Not found' });
		return answer(body);
	}) as typeof globalThis.fetch;
	return { fetch, calls };
}

const deps = (fetch: typeof globalThis.fetch, s: Settings = settings) => ({
	loadSettings: async () => s,
	fetch
});

describe('test', () => {
	it('calls /me with the values given, saved or not', async () => {
		const api = server({ 'GET /api/v1/me': () => json(200, ME) });
		const answer = await handleApi(
			{ type: 'test', url: 'hotaru.test/', token: ' hotaru_new ' },
			deps(api.fetch, { url: '', token: '', badge: false })
		);
		expect(answer).toEqual({ ok: true, value: ME });
		expect(api.calls).toEqual([
			{ route: 'GET /api/v1/me', body: undefined, auth: 'Bearer hotaru_new' }
		]);
	});

	it('explains a wrong token, a wrong address and an unreachable one', async () => {
		const wrongToken = server({ 'GET /api/v1/me': () => json(401, { message: 'Log in' }) });
		expect(
			await handleApi({ type: 'test', url: INSTANCE, token: 'x' }, deps(wrongToken.fetch))
		).toEqual({
			ok: false,
			status: 401,
			message: expect.stringContaining('doesn’t know this token')
		});

		const notHotaru = (async () => new Response('<html>', { status: 404 })) as typeof fetch;
		expect(
			await handleApi({ type: 'test', url: INSTANCE, token: 'x' }, deps(notHotaru))
		).toMatchObject({
			ok: false,
			message: `${INSTANCE} doesn’t look like a Hotaru. Check the address.`
		});

		const offline = (async () => {
			throw new TypeError('Failed to fetch');
		}) as typeof fetch;
		expect(
			await handleApi({ type: 'test', url: INSTANCE, token: 'x' }, deps(offline))
		).toMatchObject({
			ok: false,
			message: expect.stringContaining(`Can’t reach ${INSTANCE}`)
		});
	});

	it('refuses an address or token that is missing, without a request', async () => {
		const api = server({});
		expect(await handleApi({ type: 'test', url: '', token: 'x' }, deps(api.fetch))).toMatchObject({
			ok: false,
			message: 'Enter the address of your Hotaru.'
		});
		expect(
			await handleApi({ type: 'test', url: INSTANCE, token: ' ' }, deps(api.fetch))
		).toMatchObject({
			ok: false,
			message: 'Paste an API token.'
		});
		expect(api.calls).toEqual([]);
	});

	it('says so when the answer does not fit the SDK’s schema', async () => {
		const api = server({ 'GET /api/v1/me': () => json(200, { user: 'nope' }) });
		expect(
			await handleApi({ type: 'test', url: INSTANCE, token: 'x' }, deps(api.fetch))
		).toMatchObject({
			ok: false,
			message: expect.stringContaining('doesn’t understand')
		});
	});
});

describe('discover', () => {
	it('asks the server about the page, with the saved token', async () => {
		const feeds = [feed('https://a.test/feed', { subscriptionId: 's1' })];
		const api = server({ 'POST /api/v1/sources/discover': () => json(200, { feeds }) });
		const answer = await handleApi(
			{ type: 'discover', url: 'https://a.test/', links: ['https://a.test/feed'] },
			deps(api.fetch)
		);
		expect(answer).toEqual({ ok: true, value: { feeds, instance: INSTANCE } });
		expect(api.calls).toEqual([
			{
				route: 'POST /api/v1/sources/discover',
				body: { url: 'https://a.test/' },
				auth: 'Bearer hotaru_write'
			}
		]);
	});

	it('tries the page’s own feed links when the server finds nothing at the page', async () => {
		const api = server({
			'POST /api/v1/sources/discover': (body) => {
				const { url } = body as { url: string };
				if (url === 'https://a.test/private')
					return json(422, { message: 'No feed found at this address.' });
				if (url === 'https://a.test/broken') return json(422, { message: 'Not a feed.' });
				return json(200, { feeds: [feed('https://a.test/feed')] });
			}
		});
		const answer = await handleApi(
			{
				type: 'discover',
				url: 'https://a.test/private',
				links: ['https://a.test/feed', 'https://a.test/feed?alias', 'https://a.test/broken']
			},
			deps(api.fetch)
		);
		expect(answer).toEqual({
			ok: true,
			value: { feeds: [feed('https://a.test/feed')], instance: INSTANCE }
		});
		expect(api.calls).toHaveLength(4);
	});

	it('shows the server’s 422 message when nothing is found anywhere', async () => {
		const api = server({
			'POST /api/v1/sources/discover': () =>
				json(422, { message: 'No feed found at this address.' })
		});
		expect(
			await handleApi(
				{ type: 'discover', url: 'https://a.test/', links: ['https://a.test/x'] },
				deps(api.fetch)
			)
		).toEqual({ ok: false, status: 422, message: 'No feed found at this address.' });
		expect(
			await handleApi({ type: 'discover', url: 'https://a.test/', links: [] }, deps(api.fetch))
		).toEqual({ ok: false, status: 422, message: 'No feed found at this address.' });
	});

	it('does not retry other errors, and passes the server’s 403 message on', async () => {
		const api = server({
			'POST /api/v1/sources/discover': () =>
				json(403, {
					error: 'forbidden',
					message: 'This token can’t change things. Create a write token.'
				})
		});
		expect(
			await handleApi(
				{ type: 'discover', url: 'https://a.test/', links: ['https://a.test/feed'] },
				deps(api.fetch)
			)
		).toEqual({
			ok: false,
			status: 403,
			message: 'This token can’t change things. Create a write token.'
		});
		expect(api.calls).toHaveLength(1);
	});

	it('asks for the settings first when there are none', async () => {
		const api = server({});
		expect(
			await handleApi(
				{ type: 'discover', url: 'https://a.test/', links: [] },
				deps(api.fetch, { url: '', token: '', badge: false })
			)
		).toMatchObject({ ok: false, message: expect.stringContaining('Set up your Hotaru') });
		expect(api.calls).toEqual([]);
	});
});

describe('subscribe and tags', () => {
	const subscription = {
		id: 'sub1',
		sourceId: 'src1',
		type: 'rss',
		url: 'https://a.test/feed',
		siteUrl: null,
		title: 'Mine',
		customTitle: 'Mine',
		sourceTitle: 'A blog',
		paused: false,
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

	it('follows with a name and tags, leaving an empty name to the feed', async () => {
		const api = server({
			'POST /api/v1/subscriptions': () => json(201, { subscription, created: true })
		});
		const named = await handleApi(
			{ type: 'subscribe', url: 'https://a.test/feed', title: ' Mine ', tags: ['News'] },
			deps(api.fetch)
		);
		expect(named).toMatchObject({
			ok: true,
			value: { created: true, instance: INSTANCE, subscription: { id: 'sub1' } }
		});
		await handleApi(
			{ type: 'subscribe', url: 'https://a.test/feed', title: '  ', tags: [] },
			deps(api.fetch)
		);
		expect(api.calls.map((c) => c.body)).toEqual([
			{ url: 'https://a.test/feed', title: 'Mine', tags: ['News'] },
			{ url: 'https://a.test/feed', tags: [] }
		]);
	});

	it('lists tag names for suggestions', async () => {
		const api = server({
			'GET /api/v1/tags': () =>
				json(200, {
					tags: [
						{ id: 't1', name: 'Design', sourceCount: 2 },
						{ id: 't2', name: 'News', sourceCount: 5 }
					]
				})
		});
		expect(await handleApi({ type: 'tags' }, deps(api.fetch))).toEqual({
			ok: true,
			value: ['Design', 'News']
		});
	});
});
