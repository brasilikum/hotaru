import { describe, expect, it } from 'vitest';
import { isWebUrl, samePage, urlParam } from './target.ts';

describe('urlParam', () => {
	it('takes an http(s) address from ?url=', () => {
		expect(urlParam('?url=https%3A%2F%2Fa.test%2Ffeed.xml')).toBe('https://a.test/feed.xml');
		expect(urlParam('')).toBeNull();
		expect(urlParam('?url=javascript%3Aalert(1)')).toBeNull();
	});
});

describe('isWebUrl', () => {
	it('accepts only http(s) pages', () => {
		expect(isWebUrl('https://a.test')).toBe(true);
		expect(isWebUrl('chrome://extensions')).toBe(false);
		expect(isWebUrl('about:blank')).toBe(false);
		expect(isWebUrl(undefined)).toBe(false);
	});
});

describe('samePage', () => {
	it('matches a feed open in the tab, ignoring a hash and trailing slash', () => {
		expect(samePage('https://a.test/feed/', 'https://a.test/feed#top')).toBe(true);
		expect(samePage('https://a.test/feed', 'https://a.test/')).toBe(false);
	});
});
