import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { detectCharset, FeedFetchError } from './http.ts';
import { parseFeedDocument } from './parse.ts';

// Synthetic feeds that reproduce quirks seen in real subscriptions.
const fetchedAt = new Date('2026-11-12T12:00:00Z');
function fixture(name: string) {
	const bytes = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
	return new TextDecoder(detectCharset(bytes, '')).decode(bytes);
}
const parse = (name: string) =>
	parseFeedDocument(fixture(name), { feedUrl: `https://feeds.example/${name}`, fetchedAt });

describe('parseFeedDocument', () => {
	it('reads a WordPress feed: content, tracking links, lazy images, duplicates, odd dates', () => {
		const feed = parse('wordpress.xml');
		expect(feed).toMatchObject({
			format: 'rss',
			title: 'Design & Code – A Blog',
			siteUrl: 'https://blog.example.com/'
		});
		// The duplicate guid is dropped; the future date is clamped; newest first.
		expect(feed.items.map((i) => i.title)).toEqual([
			'Scheduled post from the future',
			'Undated note',
			'Ten quiet interfaces ’26'
		]);
		const [future, undated, post] = feed.items;
		expect(future!.publishedAt).toEqual(fetchedAt);
		expect(undated!.publishedAt.getTime()).toBe(fetchedAt.getTime() - 1000);
		expect(undated!.undated).toBe(true);
		expect(future!.undated).toBe(false);
		expect(post).toMatchObject({
			guid: 'https://blog.example.com/?p=4711',
			url: 'https://blog.example.com/2026/11/quiet-interfaces/',
			author: 'Ada Example',
			imageUrl: 'https://blog.example.com/wp-content/uploads/quiet-1200.jpg',
			publishedAt: new Date('2026-11-10T07:30:00Z')
		});
		expect(post!.excerpt).toMatch(/^Quiet interfaces get out of the way\. Here are ten of them\./);
		expect(post!.content).toContain('src="https://blog.example.com/wp-content/uploads/quiet.jpg"');
		expect(post!.content).toContain('href="https://blog.example.com/2026/10/loud-interfaces/"');
		expect(post!.content).not.toMatch(/script|onclick|class=|pixel\.wp\.com|track\.gif|evil|<form/);
	});

	it('reads a YouTube channel feed', () => {
		const feed = parse('youtube.xml');
		expect(feed.title).toBe('Example Channel');
		expect(feed.items[0]).toMatchObject({
			guid: 'yt:video:vid00000001',
			url: 'https://www.youtube.com/watch?v=vid00000001',
			title: 'How we built it & why',
			author: 'Example Channel',
			imageUrl: 'https://i2.ytimg.com/vi/vid00000001/hqdefault.jpg',
			publishedAt: new Date('2026-11-11T16:00:06Z')
		});
		expect(feed.items[0]!.content).toContain('<p>The whole story.</p>');
		expect(feed.items[1]!.excerpt).toBeNull();
	});

	it('reads Atom with HTML titles, xhtml and text content, and relative links', () => {
		const feed = parse('atom.xml');
		expect(feed.title).toBe('Mark <Up> Blog');
		const [grid, updated] = feed.items;
		expect(grid).toMatchObject({
			title: 'grid in practice',
			url: 'https://markup.example.net/2026/grid-in-practice',
			excerpt: 'Grid & subgrid, 2 < 3.',
			author: 'Mark Up'
		});
		expect(grid!.content).toContain('src="https://markup.example.net/2026/img/grid.png"');
		// No <published>: falls back to <updated>.
		expect(updated!.publishedAt).toEqual(new Date('2026-11-05T09:00:00Z'));
		expect(updated!.content).toBe('<p>Plain text content<br />over two lines.</p>');
	});

	it('reads JSON Feed, escaping content_text and resolving attachments', () => {
		const feed = parse('feed.json');
		expect(feed).toMatchObject({ format: 'json', title: 'Micro Notes' });
		const [plain, titled] = feed.items;
		expect(plain).toMatchObject({ guid: '2', author: 'Kim Feed' });
		expect(plain!.title).toBe('First paragraph with <angle brackets>. Second paragraph.');
		expect(plain!.content).toBe(
			'<p>First paragraph with &lt;angle brackets&gt;.</p><p>Second paragraph.</p>'
		);
		expect(titled).toMatchObject({
			title: 'A titled post',
			author: 'Guest Author',
			imageUrl: 'https://notes.example.org/images/titled.png',
			media: [
				{
					type: 'audio/x-m4a',
					url: 'https://notes.example.org/audio/titled.m4a',
					durationSeconds: 312
				}
			]
		});
	});

	it('reads RSS 1.0 (RDF)', () => {
		const feed = parse('rdf.xml');
		expect(feed.format).toBe('rdf');
		expect(feed.items[0]).toMatchObject({
			guid: 'https://news.example.jp/a/1',
			author: 'Editor',
			publishedAt: new Date('2026-11-12T00:00:00Z')
		});
	});

	it('reads podcast enclosures, durations and episode images', () => {
		const [episode] = parse('podcast.xml').items;
		expect(episode).toMatchObject({
			guid: 'ep-12',
			author: 'Host Person',
			imageUrl: 'https://podcast.example.fm/ep12.jpg',
			media: [{ type: 'audio/mpeg', url: 'https://cdn.example.fm/ep12.mp3', durationSeconds: 3605 }]
		});
	});

	it('copes with bare ampersands, missing titles, guids and links, and placeholder dates', () => {
		const feed = parse('quirky.xml');
		expect(feed.title).toBe('Quirks & Co');
		const byTitle = Object.fromEntries(feed.items.map((i) => [i.title, i]));
		expect(byTitle['Bare ampersand & no guid']).toMatchObject({
			url: 'https://quirks.example.de/artikel/eins?ref=home',
			guid: 'https://quirks.example.de/artikel/eins?ref=home',
			author: 'Die Redaktion',
			publishedAt: new Date('2026-11-11T13:00:00Z')
		});
		const untitled = feed.items.find((i) => i.title.startsWith('An item without a title'));
		expect(untitled?.publishedAt).toEqual(new Date('2026-10-11T06:00:00Z'));
		const textOnly = byTitle['No title, no link, no guid: only text.'];
		expect(textOnly?.guid).toMatch(/^hash:[0-9a-f]{32}$/);
		expect(textOnly?.url).toBeNull();
		// 1970 is a placeholder: the item gets the fetch time (minus its position).
		expect(byTitle['Placeholder date']!.publishedAt.getTime()).toBeGreaterThan(
			fetchedAt.getTime() - 10_000
		);
		expect(byTitle['ISO date without zone']!.publishedAt).toEqual(new Date('2026-11-10T12:00:00Z'));
	});

	it('gives the same guid to the same guid-less entry on every fetch', () => {
		const first = parse('quirky.xml').items.find((i) => i.guid.startsWith('hash:'));
		const again = parseFeedDocument(fixture('quirky.xml'), {
			feedUrl: 'https://feeds.example/quirky.xml',
			fetchedAt: new Date('2026-11-13T12:00:00Z')
		}).items.find((i) => i.title === first?.title);
		expect(again?.guid).toBe(first?.guid);
	});

	it('decodes ISO-8859-1 feeds', () => {
		const feed = parse('latin1.xml');
		expect(feed.title).toBe('Grüße aus Köln');
		expect(feed.items[0]!.title).toBe('Über Märkte');
	});

	it('reports HTML pages as not a feed and broken XML as a parse error', () => {
		const kind = (name: string) => {
			try {
				parse(name);
			} catch (error) {
				return (error as FeedFetchError).kind;
			}
		};
		expect(kind('html-page.html')).toBe('not_feed');
		expect(kind('truncated.xml')).toBe('parse');
		expect(() =>
			parseFeedDocument('{"hello":"world"}', { feedUrl: 'https://x.test', fetchedAt })
		).toThrow(FeedFetchError);
	});

	it('returns no items for an empty feed', () => {
		const feed = parseFeedDocument(
			'<rss version="2.0"><channel><title>Empty</title></channel></rss>',
			{
				feedUrl: 'https://x.test/feed',
				fetchedAt
			}
		);
		expect(feed.items).toEqual([]);
		expect(feed.title).toBe('Empty');
	});
});
