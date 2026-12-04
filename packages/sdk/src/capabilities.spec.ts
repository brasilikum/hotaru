import { describe, expect, it } from 'vitest';
import { capabilities, findCapability, scopeAllows } from './capabilities.ts';
import { createClient } from './client.ts';
import { openApiDocument } from './openapi.ts';

// The server side of the parity (every route has a capability) is in
// apps/web/src/routes/api/capabilities.spec.ts.
describe('capability parity', () => {
	const client = createClient({ baseUrl: 'http://x' });

	it('gives every capability a client method', () => {
		const missing = capabilities.map((c) => c.id).filter((id) => !(id in client));
		expect(missing).toEqual([]);
	});

	it('lists every client method as a capability', () => {
		const ids = new Set<string>(capabilities.map((c) => c.id));
		expect(Object.keys(client).filter((method) => !ids.has(method))).toEqual([]);
	});

	it('has one capability per ID and per route', () => {
		const ids = capabilities.map((c) => c.id);
		const routes = capabilities.map((c) => `${c.method} ${c.path}`);
		expect(new Set(ids).size).toBe(ids.length);
		expect(new Set(routes).size).toBe(routes.length);
	});

	it('only lets GET capabilities need less than cron, except changes-nothing POSTs', () => {
		const readOnlyPosts = capabilities
			.filter((c) => c.method !== 'GET' && c.scope === 'read')
			.map((c) => c.id);
		expect(readOnlyPosts.sort()).toEqual(['previewActionRule', 'previewFilter', 'resolveView']);
	});
});

describe('findCapability', () => {
	it('finds a route by its template or its SvelteKit route ID', () => {
		expect(findCapability('PATCH', '/api/v1/items/{id}')?.id).toBe('updateItem');
		expect(findCapability('patch', '/api/v1/items/[id]')?.id).toBe('updateItem');
		expect(findCapability('POST', '/api/v1/sources/[id]/refresh')?.id).toBe('refreshSource');
		expect(findCapability('PUT', '/api/v1/items/[id]')).toBeUndefined();
	});
});

describe('scopeAllows', () => {
	it('lets subscribe read, find and follow feeds, and nothing else (SI-570)', () => {
		const allowed = capabilities.filter((c) => scopeAllows('subscribe', c.scope)).map((c) => c.id);
		const reads = capabilities.filter((c) => c.scope === 'read').map((c) => c.id);
		expect(allowed.sort()).toEqual([...reads, 'discover', 'previewSource', 'subscribe'].sort());
		expect(scopeAllows('subscribe', 'cron')).toBe(false);
		expect(scopeAllows('subscribe', 'write')).toBe(false);
		expect(scopeAllows('cron', 'subscribe')).toBe(false);
		expect(scopeAllows('read', 'subscribe')).toBe(false);
		expect(scopeAllows('write', 'subscribe')).toBe(true);
	});

	it('orders read < cron < write, and keeps session capabilities from every token', () => {
		expect(scopeAllows('read', 'read')).toBe(true);
		expect(scopeAllows('read', 'cron')).toBe(false);
		expect(scopeAllows('cron', 'read')).toBe(true);
		expect(scopeAllows('cron', 'cron')).toBe(true);
		expect(scopeAllows('cron', 'write')).toBe(false);
		expect(scopeAllows('write', 'write')).toBe(true);
		for (const scope of ['read', 'cron', 'subscribe', 'write'] as const) {
			expect(scopeAllows(scope, 'session')).toBe(false);
		}
	});
});

describe('openApiDocument', () => {
	const doc = openApiDocument({ serverUrl: 'https://hotaru.test' });

	it('has an operation for every capability', () => {
		const operations = Object.values(doc.paths).flatMap((ops) =>
			Object.values(ops).map((op) => (op as { operationId: string }).operationId)
		);
		expect(operations.sort()).toEqual(capabilities.map((c) => c.id).sort());
	});

	it('describes parameters, bodies, statuses and scopes', () => {
		const patch = doc.paths['/api/v1/items/{id}']!.patch as Record<string, unknown>;
		expect(patch.parameters).toEqual([
			{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }
		]);
		expect(patch['x-scope']).toBe('write');
		expect(JSON.stringify(patch.requestBody)).toContain('voteReason');

		const search = doc.paths['/api/v1/search']!.get as { parameters: { name: string }[] };
		expect(search.parameters.map((p) => p.name)).toContain('q');

		const revoke = doc.paths['/api/v1/tokens/{id}']!.delete as { responses: object };
		expect(Object.keys(revoke.responses)).toEqual(['204', '429', 'default']);
		const research = doc.paths['/api/v1/items/{id}/research']!.post as Record<string, unknown>;
		expect(research['x-expensive']).toBe(true);
		expect(patch['x-expensive']).toBeUndefined();

		const events = doc.paths['/api/v1/events']!.get as { responses: Record<string, object> };
		expect(JSON.stringify(events.responses['200'])).toContain('text/event-stream');
		expect(doc.servers).toEqual([{ url: 'https://hotaru.test' }]);
	});

	it('is plain JSON', () => {
		expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
	});
});
