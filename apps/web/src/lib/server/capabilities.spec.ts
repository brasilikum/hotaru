// Capability parity (SI-558), the server's half: every API route is in the SDK's capability
// list, and the browser reaches the server only through the SDK. The client's half is in
// packages/sdk/src/capabilities.spec.ts.
import { capabilities } from '@hotaru/sdk';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', '..');
const ROUTES = join(SRC, 'routes');

function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory() ? files(path) : [path];
	});
}

/** A route file's URL template: routes/api/v1/items/[id]/+server.ts → /api/v1/items/{id}. */
const template = (file: string) =>
	'/' +
	relative(ROUTES, file)
		.split(sep)
		.slice(0, -1)
		.filter((part) => !/^\(.+\)$/.test(part))
		.join('/')
		.replace(/\[([^\]]+)\]/g, '{$1}');

describe('capability parity', () => {
	it('lists every API route and method as a capability, and nothing else', () => {
		const served = files(ROUTES)
			.filter((file) => file.endsWith('+server.ts'))
			.map((file) => ({ file, path: template(file) }))
			.filter(({ path }) => path === '/health' || path.startsWith('/api/'))
			.flatMap(({ file, path }) =>
				[
					...readFileSync(file, 'utf8').matchAll(
						/export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE)\b/g
					)
				].map(([, method]) => `${method} ${path}`)
			)
			.sort();
		const listed = capabilities.map((c) => `${c.method} ${c.path}`).sort();
		expect(served).toEqual(listed);
	});
});

/**
 * Server routes outside the API, each with its reason. Anything else the server answers belongs
 * under /api/v1 with a capability.
 */
const OUTSIDE_THE_API = new Set([
	// An item's cached image, for <img src>: media, not data (SI-527).
	'/images/{itemId}',
	// The starred feed for feed readers, opened by its own secret, not a login (SI-529).
	'/feeds/starred/{token}'
]);

describe('server routes', () => {
	it('are API routes, /health, or one of the few with a reason to be elsewhere', () => {
		const elsewhere = files(ROUTES)
			.filter((file) => file.endsWith('+server.ts'))
			.map(template)
			.filter((path) => path !== '/health' && !path.startsWith('/api/'));
		expect(elsewhere.sort()).toEqual([...OUTSIDE_THE_API].sort());
	});
});

/**
 * Pages whose forms post to a SvelteKit action rather than the API: logging in and out, and
 * the pages around it, which Better Auth runs on cookies (docs/architecture/decisions/ADR-0006).
 */
const FORM_ACTIONS_ALLOWED = new Set([
	'routes/(app)/logout/+page.server.ts',
	'routes/(public)/login/+page.server.ts',
	'routes/(public)/register/+page.server.ts',
	'routes/(public)/forgot-password/+page.server.ts',
	'routes/(public)/reset-password/+page.server.ts'
]);

describe('the browser uses the SDK', () => {
	const source = files(SRC).filter(
		(file) =>
			/\.(ts|svelte)$/.test(file) &&
			!file.endsWith('.spec.ts') &&
			!file.includes(`${sep}service-worker${sep}`) &&
			!file.endsWith('+server.ts')
	);

	it('has no form actions besides the login pages', () => {
		const withActions = source
			.filter((file) => /export const actions\b/.test(readFileSync(file, 'utf8')))
			.map((file) => relative(SRC, file).split(sep).join('/'))
			.filter((file) => !FORM_ACTIONS_ALLOWED.has(file));
		expect(withActions).toEqual([]);
	});

	it('never calls the API with fetch or EventSource directly', () => {
		const direct = source
			.filter((file) => /fetch\(\s*[`'"]\/api\/|new EventSource\(/.test(readFileSync(file, 'utf8')))
			.map((file) => relative(SRC, file));
		expect(direct).toEqual([]);
	});
});
