import { describe, expect, it } from 'vitest';
import { decodeEntities, htmlToMarkdown } from './html.ts';

describe('article HTML as Markdown (SI-560)', () => {
	it('keeps paragraphs, headings and emphasis', () => {
		expect(
			htmlToMarkdown(
				'<h2>Fireflies</h2><p>They <strong>glow</strong> at <em>dusk</em>.</p><p>Two</p>'
			)
		).toBe('## Fireflies\n\nThey **glow** at *dusk*.\n\nTwo');
	});

	it('keeps lists, numbered and nested', () => {
		expect(
			htmlToMarkdown('<ol start="3"><li>One</li><li>Two<ul><li>a</li></ul></li></ol><p>After</p>')
		).toBe('3. One\n4. Two\n  - a\n\nAfter');
	});

	it('keeps quotes and code', () => {
		expect(
			htmlToMarkdown('<blockquote><p>Said</p></blockquote><pre><code>a &lt; b\n  c</code></pre>')
		).toBe('> Said\n\n```\na < b\n  c\n```');
		expect(htmlToMarkdown('<p>Run <code>ls *_x</code> now</p>')).toBe('Run `ls *_x` now');
	});

	it('keeps http links and drops the others', () => {
		expect(
			htmlToMarkdown(
				'<p><a href="https://a.test/x?y=1&amp;z=2">read</a> <a href="javascript:alert(1)">no</a></p>'
			)
		).toBe('[read](https://a.test/x?y=1&z=2) no');
	});

	it('drops scripts, styles, iframes and images without words', () => {
		expect(
			htmlToMarkdown(
				'<p>A<script>evil()</script><style>p{}</style><iframe src="x"></iframe><img src="x"><img alt="A chart"> B</p>'
			)
		).toBe('A[A chart] B');
	});

	it('escapes Markdown in the text and removes control characters', () => {
		expect(htmlToMarkdown('<p># not a *heading* [x]\u001b]0;pwned\u0007</p>')).toBe(
			'\\# not a \\*heading\\* \\[x\\]\\]0;pwned'
		);
	});

	it('decodes entities', () => {
		expect(decodeEntities('&amp; &#8217; &#x2019; &hellip; &bogus;')).toBe('& ’ ’ … &bogus;');
	});
});
