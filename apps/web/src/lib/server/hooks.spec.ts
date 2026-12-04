// The request hooks' checks for SI-563, `identity` then `guard` as hooks.server.ts runs them
// (after Better Auth's handler, which needs SvelteKit's request store): the admin API refuses
// tokens, and the API's rate limit answers 429 with Retry-After. The routes themselves are
// tested in isolation.spec.ts, which calls them past the hooks.
import { createApiToken, runtime, startRuntime } from '@hotaru/core';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Handle } from '@sveltejs/kit/hooks';
import { guard, identity } from './guard.ts';
import { API_LIMITS } from './rate-limits.ts';

/** identity, then guard, as SvelteKit's sequence() chains them (it needs the request store). */
const handle: Handle = ({ event, resolve }) =>
	identity({ event, resolve: async (next) => guard({ event: next, resolve }) });

let user: string;
let admin: string;

function insertUser(name: string, role: 'user' | 'admin') {
	const id = crypto.randomUUID();
	runtime()
		.sqlite.prepare('insert into users (id, name, email, role) values (?, ?, ?, ?)')
		.run(id, name, `${name}@example.test`, role);
	return id;
}

const reached: string[] = [];

/** Runs a request through the hooks; the route itself answers 200 "reached". */
async function request(path: string, routeId: string, token: string, method = 'GET') {
	const url = new URL(`http://hotaru.test${path}`);
	const event = {
		url,
		request: new Request(url, { method, headers: { authorization: `Bearer ${token}` } }),
		route: { id: routeId },
		params: {},
		locals: {},
		cookies: { get: () => undefined, getAll: () => [], set() {}, delete() {}, serialize: () => '' },
		getClientAddress: () => '127.0.0.1',
		setHeaders: () => {},
		isDataRequest: false,
		isSubRequest: false,
		isRemoteRequest: false,
		platform: undefined,
		fetch: () => Promise.reject(new Error('No fetch in tests'))
	};
	return handle({
		event: event as never,
		resolve: async () => {
			reached.push(path);
			return new Response('reached');
		}
	});
}

beforeAll(() => {
	process.env.BETTER_AUTH_SECRET ??= 'hooks-test-secret-hooks-test-secret-hooks';
	startRuntime({ databasePath: ':memory:' });
	user = insertUser('user', 'user');
	admin = insertUser('admin', 'admin');
});

describe('the admin API', () => {
	it('refuses every token, an admin’s too', async () => {
		for (const owner of [user, admin]) {
			const { token } = createApiToken(runtime().db, owner, { name: 't', scope: 'write' });
			const response = await request('/api/v1/admin/accounts', '/api/v1/admin/accounts', token);
			expect(response.status).toBe(403);
		}
		expect(reached).not.toContain('/api/v1/admin/accounts');
	});
});

describe('the API rate limit', () => {
	it('answers 429 with Retry-After once a user made too many requests', async () => {
		const { token } = createApiToken(runtime().db, user, { name: 'busy', scope: 'read' });
		for (let i = 0; i < API_LIMITS.requests.max; i++) {
			expect((await request('/api/v1/stream', '/api/v1/stream', token)).status).toBe(200);
		}
		const limited = await request('/api/v1/stream', '/api/v1/stream', token);
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(await limited.json()).toMatchObject({ error: 'rate_limited' });
	});

	it('doesn’t count pages', async () => {
		const { token } = createApiToken(runtime().db, admin, { name: 'pages', scope: 'read' });
		// A token is only for /api: a page with one gets the login redirect, never a 429.
		const response = await request('/stories', '/(app)/stories', token);
		expect(response.status).toBe(303);
	});
});
