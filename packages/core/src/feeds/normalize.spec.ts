import { describe, expect, it } from 'vitest';
import { canonicalUrl, cleanHtml, htmlToText, parseDate, truncate } from './normalize.ts';

describe('canonicalUrl', () => {
	it('resolves relative links and drops tracking parameters and fragments', () => {
		expect(
			canonicalUrl(
				'/post?utm_source=rss&utm_medium=feed&id=7&fbclid=x#comments',
				'https://a.test/blog/'
			)
		).toBe('https://a.test/post?id=7');
	});

	it('keeps hashbang routes', () => {
		expect(canonicalUrl('https://a.test/#!/post/1')).toBe('https://a.test/#!/post/1');
	});

	it('rejects non-http URLs', () => {
		expect(canonicalUrl('javascript:alert(1)')).toBeUndefined();
		expect(canonicalUrl('mailto:a@b.test')).toBeUndefined();
		expect(canonicalUrl('   ')).toBeUndefined();
	});
});

describe('parseDate', () => {
	const iso = (value: string) => parseDate(value)?.toISOString();

	it.each([
		['Tue, 10 Nov 2026 09:30:00 +0100', '2026-11-10T08:30:00.000Z'],
		['Tue, 10 Nov 2026 09:30:00 GMT', '2026-11-10T09:30:00.000Z'],
		['Tue, 10 Nov 2026 09:30:00 CEST', '2026-11-10T07:30:00.000Z'],
		['Tue, 10 Nov 2026 09:30:00 PST', '2026-11-10T17:30:00.000Z'],
		['10 Nov 2026 09:30:00 GMT+1', '2026-11-10T08:30:00.000Z'],
		['Di, 10 Nov 2026 09:30:00 +0100', '2026-11-10T08:30:00.000Z'],
		['Mi, 11 Okt 2026 08:00:00 MESZ', '2026-10-11T06:00:00.000Z'],
		['11 Dez. 2026 08:00:00 MEZ', '2026-12-11T07:00:00.000Z'],
		['2026-11-10T09:30:00+09:00', '2026-11-10T00:30:00.000Z'],
		['2026-11-10T09:30:00.123Z', '2026-11-10T09:30:00.123Z'],
		['2026-11-10T09:30:00', '2026-11-10T09:30:00.000Z'],
		['2026-11-10 09:30:00', '2026-11-10T09:30:00.000Z'],
		['2026-11-10', '2026-11-10T00:00:00.000Z'],
		['2026-11-10T09:30:00+0100', '2026-11-10T08:30:00.000Z']
	])('%s', (input, expected) => {
		expect(iso(input)).toBe(expected);
	});

	it('rejects garbage and placeholder dates', () => {
		expect(parseDate('yesterday')).toBeUndefined();
		expect(parseDate('')).toBeUndefined();
		expect(parseDate('Thu, 01 Jan 1970 00:00:00 +0000')).toBeUndefined();
	});
});

describe('cleanHtml', () => {
	it('removes scripts, styles, handlers, forms and unknown iframes', () => {
		const html = cleanHtml(
			`<p class="x" style="color:red" onclick="steal()">Hi</p><script>bad()</script><style>p{}</style>
			<form><input name="q"></form><iframe src="https://evil.test/"></iframe>
			<iframe src="https://www.youtube.com/embed/abc"></iframe>`
		);
		expect(html).toContain('<p>Hi</p>');
		expect(html).toContain('src="https://www.youtube-nocookie.com/embed/abc"');
		expect(html).not.toMatch(/script|style|onclick|form|input|evil/);
	});

	it('makes links and images absolute and loads lazy images', () => {
		const html = cleanHtml(
			'<a href="../b">b</a><img src="data:image/gif;base64,AA" data-src="img/x.jpg" srcset="/s.jpg 1x, /l.jpg 2x">',
			'https://a.test/blog/post/'
		);
		expect(html).toContain('href="https://a.test/blog/b"');
		expect(html).toContain('src="https://a.test/blog/post/img/x.jpg"');
		expect(html).not.toContain('srcset');
		expect(cleanHtml('<img srcset="/a b.jpg 800w, /a b-300.jpg 300w">', 'https://a.test/')).toBe(
			'<img src="https://a.test/a%20b.jpg" />'
		);
	});

	it('drops tracking pixels and javascript links', () => {
		const html = cleanHtml(
			'<p>x</p><img src="https://a.test/p.gif" width="1" height="1"><img src="https://pixel.wp.com/g.gif"><a href="javascript:x()">j</a>'
		);
		expect(html).toBe('<p>x</p><a>j</a>');
	});

	it('moves YouTube players to the no-cookie host and sets what a player needs', () => {
		const html = cleanHtml(
			'<iframe src="https://www.youtube.com/embed/abc?start=5" allow="camera; microphone" width="560" height="315" onload="x()"></iframe>'
		);
		expect(html).toBe(
			'<iframe src="https://www.youtube-nocookie.com/embed/abc?start=5" width="560" height="315" title="Embedded video" allow="encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>'
		);
		expect(
			cleanHtml('<iframe src="https://player.vimeo.com/video/1" title="A film"></iframe>')
		).toContain('title="A film"');
	});

	it('drops empty paragraphs but keeps paragraphs with an image', () => {
		expect(
			cleanHtml(
				'<p></p><p> &nbsp; </p><p><br></p><p>Text</p><p><img src="https://a.test/x.jpg"></p>'
			)
		).toBe('<p>Text</p><p><img src="https://a.test/x.jpg" /></p>');
	});

	it('turns a picture into its img, without the srcset-only sources', () => {
		expect(
			cleanHtml(
				'<figure><picture><source srcset="/a.webp 1x" type="image/webp"><img src="/a.jpg" alt="A"></picture><figcaption>Cap</figcaption></figure>',
				'https://a.test/'
			)
		).toBe(
			'<figure><img src="https://a.test/a.jpg" alt="A" /><figcaption>Cap</figcaption></figure>'
		);
		// Audio and video sources have a src and stay.
		expect(
			cleanHtml('<audio controls><source src="https://a.test/a.mp3" type="audio/mpeg"></audio>')
		).toBe(
			'<audio controls><source src="https://a.test/a.mp3" type="audio/mpeg"></source></audio>'
		);
	});

	it('prefers the lazy-loaded image over a blurred preview', () => {
		expect(cleanHtml('<img src="/blur.jpg" data-src="/real.jpg">', 'https://a.test/')).toBe(
			'<img src="https://a.test/real.jpg" />'
		);
		expect(
			cleanHtml(
				'<img src="data:image/gif;base64,AA" data-lazy-srcset="/l.jpg 1.5x, /s.jpg 1x">',
				'https://a.test/'
			)
		).toBe('<img src="https://a.test/l.jpg" />');
	});

	it('turns emoji images into their character', () => {
		expect(
			cleanHtml(
				'<p>Done <img draggable="false" class="emoji" alt="✅" src="https://s.w.org/images/core/emoji/15.0.3/72x72/2705.png"></p>'
			)
		).toBe('<p>Done ✅</p>');
	});

	it('returns undefined when nothing is left', () => {
		expect(cleanHtml('<script>x</script>')).toBeUndefined();
		expect(cleanHtml('  ')).toBeUndefined();
	});
});

describe('htmlToText', () => {
	it('decodes entities, separates blocks and skips scripts', () => {
		expect(htmlToText('<p>Tom&nbsp;&amp;&#8211;Jerry</p><p>Two</p><script>x</script>')).toBe(
			'Tom &–Jerry Two'
		);
	});
});

describe('truncate', () => {
	it('cuts at a word boundary', () => {
		expect(truncate('alpha beta gamma delta', 15)).toBe('alpha beta…');
		expect(truncate('short', 12)).toBe('short');
	});
});
