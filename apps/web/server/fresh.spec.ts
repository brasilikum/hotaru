import { describe, expect, it } from 'vitest';
import { neverStale, NO_CACHE } from './fresh.ts';

const headers = (url: string) => {
	const set: Record<string, string> = {};
	neverStale(
		{ url },
		{ setHeader: (name: string, value: string) => ((set[name] = value), undefined as never) }
	);
	return set;
};

describe('files that must never be stale', () => {
	it('are the service worker and the deployed version, with or without a query', () => {
		expect(headers('/service-worker.js')).toEqual({
			'cache-control': NO_CACHE,
			'cdn-cache-control': 'no-store'
		});
		expect(headers('/service-worker.js?v=2')['cache-control']).toBe(NO_CACHE);
		expect(headers('/_app/version.json')['cache-control']).toBe(NO_CACHE);
	});

	it('leave everything else to adapter-node and the app', () => {
		expect(headers('/')).toEqual({});
		expect(headers('/_app/immutable/entry/start.js')).toEqual({});
		expect(headers('/service-worker.js.map')).toEqual({});
	});
});
