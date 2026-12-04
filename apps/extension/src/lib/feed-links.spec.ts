import { describe, expect, it } from 'vitest';
import { feedLinks, type RawLink } from './feed-links.ts';

const link = (type: string, href: string, rel = 'alternate'): RawLink => ({ rel, type, href });

describe('feedLinks', () => {
	it('keeps the alternate links of feed types, each once, in page order', () => {
		expect(
			feedLinks([
				link('application/rss+xml', 'https://a.test/feed'),
				link('text/css', 'https://a.test/style.css', 'stylesheet'),
				link('application/atom+xml', 'https://a.test/atom'),
				link('application/rss+xml', 'https://a.test/feed'),
				link('application/feed+json', 'https://a.test/feed.json'),
				link('text/html', 'https://a.test/de/', 'alternate')
			])
		).toEqual(['https://a.test/feed', 'https://a.test/atom', 'https://a.test/feed.json']);
	});

	it('understands rel lists, upper case and type parameters', () => {
		expect(
			feedLinks([
				link('Application/RSS+XML; charset=utf-8', 'https://a.test/rss', 'home Alternate')
			])
		).toEqual(['https://a.test/rss']);
	});

	it('leaves out oEmbed and REST JSON, and addresses that are not http(s)', () => {
		expect(
			feedLinks([
				link('application/json', 'https://a.test/wp-json/wp/v2/pages/1'),
				link('application/json', 'https://a.test/oembed?url=x'),
				link('application/rss+xml', 'javascript:alert(1)'),
				link('application/json', 'https://a.test/feed.json')
			])
		).toEqual(['https://a.test/feed.json']);
	});
});
