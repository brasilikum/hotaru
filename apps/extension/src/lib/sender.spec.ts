import { describe, expect, it } from 'vitest';
import type { Request } from './messages.ts';
import { permitted } from './sender.ts';

const BASE = 'chrome-extension://abc/';
const links = [{ rel: 'alternate', type: 'application/rss+xml', href: 'https://a.test/feed' }];
const api: Request[] = [
	{ type: 'test', url: 'https://evil.test', token: 'x' },
	{ type: 'discover', url: 'https://a.test', links: [] },
	{ type: 'subscribe', url: 'https://a.test/feed', title: '', tags: [] },
	{ type: 'tags' },
	{ type: 'syncBadge' }
];

describe('permitted', () => {
	it('lets the extension’s pages ask anything, in the popup or in a tab', () => {
		for (const request of api) {
			expect(permitted(request, { url: `${BASE}popup.html` }, BASE)).toBe(request);
			expect(permitted(request, { url: `${BASE}options.html`, tab: { id: 3 } }, BASE)).toBe(
				request
			);
		}
	});

	it('keeps a content script from the API (SI-570)', () => {
		for (const request of api) {
			expect(permitted(request, { url: 'https://a.test/', tab: { id: 3 } }, BASE)).toBeNull();
		}
		expect(permitted({ type: 'tags' }, {}, BASE)).toBeNull();
	});

	it('lets a content script count only for its own tab', () => {
		expect(
			permitted(
				{ type: 'pageLinks', links, tabId: 99 },
				{ url: 'https://a.test/', tab: { id: 3 } },
				BASE
			)
		).toEqual({ type: 'pageLinks', links, tabId: 3 });
		expect(
			permitted({ type: 'pageLinks', links, tabId: 99 }, { url: 'https://a.test/' }, BASE)
		).toBeNull();
	});
});
