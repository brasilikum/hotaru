import { Parser } from 'htmlparser2';
import { describe, expect, it } from 'vitest';
import { linkTarget, renderMarkdown, sanitize } from './markdown.ts';

const origin = 'https://hotaru.test';
const render = (text: string) => renderMarkdown(text, origin).trim();

/** Every element the output has, with its attributes, as a browser would read it. */
function elements(html: string) {
	const found: { name: string; attributes: Record<string, string> }[] = [];
	const parser = new Parser({ onopentag: (name, attributes) => found.push({ name, attributes }) });
	parser.write(html);
	parser.end();
	return found;
}

describe('renderMarkdown (SI-584)', () => {
	it('sets bold, italics, inline code and line breaks', () => {
		expect(render('A **bold** and *quiet* `word`\nnext line')).toBe(
			'<p>A <strong>bold</strong> and <em>quiet</em> <code>word</code><br />next line</p>'
		);
	});

	it('sets unordered and ordered lists, keeping the first number', () => {
		const html = render('- one\n- two\n\n3. three\n4. four');
		expect(html).toContain('<ul>\n<li>one</li>\n<li>two</li>\n</ul>');
		expect(html).toContain('<ol start="3">\n<li>three</li>\n<li>four</li>\n</ol>');
	});

	it('sets a code block and keeps what is in it as text', () => {
		expect(render('```js\nlet b = "<b>";\n```')).toBe(
			'<pre><code>let b = "&lt;b&gt;";\n</code></pre>'
		);
	});

	it('copes with Markdown cut off while the answer is written', () => {
		expect(render('**half')).toBe('<p>**half</p>');
		expect(render('```\nstill open')).toBe('<pre><code>still open\n</code></pre>');
		expect(render('- one\n- t')).toBe('<ul>\n<li>one</li>\n<li>t</li>\n</ul>');
		// A list's first dash doesn't turn the line above into a heading for a moment.
		expect(render('Here are two:\n-')).toBe('<p>Here are two:<br />-</p>');
		expect(render('Here are two:\n- ')).toBe('<p>Here are two:<br />- </p>');
		expect(render('Here are two:\n- a')).toBe('<p>Here are two:</p>\n<ul>\n<li>a</li>\n</ul>');
	});

	it('opens a link elsewhere in a new tab, without a referrer', () => {
		expect(render('See [the site](https://example.com/a?b=1)')).toBe(
			'<p>See <a href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer nofollow">the site</a></p>'
		);
		expect(render('<https://example.com>')).toContain('href="https://example.com/"');
		expect(render('Mail [me](mailto:me@example.com)')).toContain('href="mailto:me@example.com"');
	});

	it('keeps a link into the app in the app', () => {
		expect(render('[Your item](/items/42)')).toBe('<p><a href="/items/42">Your item</a></p>');
		expect(render('[Costs](https://hotaru.test/settings/costs#key)')).toBe(
			'<p><a href="/settings/costs#key">Costs</a></p>'
		);
	});

	it('shows the less common Markdown as readable text', () => {
		expect(render('# Heading')).toBe('<p><strong>Heading</strong></p>');
		expect(render('> quoted')).toBe('<p>quoted</p>');
		expect(render('![a firefly](https://example.com/f.png)')).toBe('<p>a firefly</p>');
		expect(render('| a | b |\n|---|---|\n| 1 | 2 |')).toBe(
			'<p>| a | b |<br />|---|---|<br />| 1 | 2 |</p>'
		);
		expect(render('~~gone~~')).toBe('<p>gone</p>');
	});
});

describe('renderMarkdown keeps scripts out (SI-584)', () => {
	const attacks = [
		'<script>alert(1)</script>',
		'Hi <script>alert(1)</script> there',
		'<img src=x onerror=alert(1)>',
		'Text <img src=x onerror="alert(1)"> text',
		'<a href="javascript:alert(1)">click</a>',
		'<iframe src="https://evil.example"></iframe>',
		'<svg onload=alert(1)>',
		'<style>body{display:none}</style>',
		'<b onclick="alert(1)">bold</b>',
		'[click](javascript:alert(1))',
		'[click](JaVaScRiPt:alert(1))',
		'[click](javascript&colon;alert(1))',
		'[click](&#106;avascript:alert(1))',
		'[click](data:text/html,<script>alert(1)</script>)',
		'[click](vbscript:msgbox(1))',
		'[click](//evil.example)',
		'[click](https://example.com "a\\" onclick=\\"alert(1)")',
		'![x](javascript:alert(1))',
		'<https://example.com" onmouseover="alert(1)>',
		'**<img src=x onerror=alert(1)>**',
		'- <script>alert(1)</script>'
	];
	const allowed = ['p', 'br', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'a'];

	it.each(attacks)('%s', (attack) => {
		for (const { name, attributes } of elements(render(attack))) {
			expect(allowed).toContain(name);
			for (const attribute of Object.keys(attributes))
				expect(['href', 'target', 'rel', 'start']).toContain(attribute);
			if (attributes.href) expect(attributes.href).toMatch(/^(https?:\/\/|mailto:|\/(?![/\\]))/);
			if (attributes.href?.startsWith('http'))
				expect(attributes).toMatchObject({ target: '_blank', rel: 'noopener noreferrer nofollow' });
		}
	});

	it('shows HTML in an answer as the text it is', () => {
		expect(render('<script>alert(1)</script>')).toBe(
			'<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>'
		);
		expect(render('Use <b>bold</b> here')).toBe('<p>Use &lt;b&gt;bold&lt;/b&gt; here</p>');
	});

	it('leaves a link it may not follow as its text', () => {
		expect(render('[click](javascript:alert(1))')).toBe('<p>click</p>');
		expect(render('[click](data:text/html,hi)')).toBe('<p>click</p>');
	});
});

describe('linkTarget (SI-584)', () => {
	it('tells links into the app from links elsewhere', () => {
		expect(linkTarget('/items/1', origin)).toEqual({ href: '/items/1', internal: true });
		expect(linkTarget('https://example.com', origin)).toEqual({
			href: 'https://example.com/',
			internal: false
		});
	});

	it('takes protocol-relative and backslash tricks for links elsewhere', () => {
		expect(linkTarget('//evil.example/x', origin)).toEqual({
			href: 'https://evil.example/x',
			internal: false
		});
		expect(linkTarget('/\\evil.example', origin)?.internal).toBe(false);
		expect(linkTarget('https://hotaru.test.evil.example/', origin)?.internal).toBe(false);
	});

	it('refuses anything but http, https and mailto', () => {
		for (const href of ['javascript:alert(1)', ' JAVASCRIPT:alert(1)', 'data:,x', 'file:///etc'])
			expect(linkTarget(href, origin)).toBeNull();
	});
});

describe('sanitize, on its own (SI-584)', () => {
	it('escapes tags outside the allowlist, with what is in them', () => {
		expect(sanitize('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
		expect(sanitize('<img src="x" onerror="alert(1)" />')).toBe('&lt;img /&gt;');
	});

	it('drops handlers, styles and links it may not follow', () => {
		expect(sanitize('<a href="https://e.example" onclick="alert(1)">x</a>')).toBe(
			'<a href="https://e.example">x</a>'
		);
		expect(sanitize('<p style="position:fixed">x</p>')).toBe('<p>x</p>');
		expect(sanitize('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
		expect(sanitize('<a href="JaVaScRiPt:alert(1)">x</a>')).toBe('<a>x</a>');
		expect(sanitize('<a href="data:text/html,hi">x</a>')).toBe('<a>x</a>');
		expect(sanitize('<a href="//evil.example">x</a>')).toBe('<a>x</a>');
	});

	it('gives a link that opens a new tab no opener and no referrer', () => {
		expect(sanitize('<a href="https://e.example" target="top" rel="opener">x</a>')).toBe(
			'<a href="https://e.example" target="_blank" rel="noopener noreferrer nofollow">x</a>'
		);
	});
});
