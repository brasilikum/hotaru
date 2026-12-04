/**
 * An article's HTML as Markdown for the reader (SI-560), so pi-tui's Markdown component sets it
 * with headings, lists, quotes, code and links. Feeds send all kinds of HTML; this keeps the
 * structure a reader needs and drops the rest (scripts, styles, images, iframes, forms). Text
 * from the feed is escaped, so a stray `*` or `#` stays text, and control characters go.
 */
import { safe } from '../format.ts';

const ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	hellip: '…',
	mdash: '—',
	ndash: '–',
	lsquo: '‘',
	rsquo: '’',
	ldquo: '“',
	rdquo: '”',
	laquo: '«',
	raquo: '»',
	middot: '·',
	bull: '•',
	copy: '©',
	reg: '®',
	trade: '™',
	times: '×',
	deg: '°',
	shy: ''
};

/** `&amp;`, `&#8217;` and `&#x2019;` as the characters they stand for. */
export function decodeEntities(text: string) {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
		if (name[0] === '#') {
			const code =
				name[1] === 'x' || name[1] === 'X'
					? Number.parseInt(name.slice(2), 16)
					: Number.parseInt(name.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: '';
		}
		return ENTITIES[name.toLowerCase()] ?? whole;
	});
}

/** Escapes what Markdown would read as syntax in plain text. */
const escapeText = (text: string) => text.replace(/([\\`*_[\]<>#|~])/g, '\\$1');

const DROP = new Set([
	'script',
	'style',
	'noscript',
	'template',
	'iframe',
	'svg',
	'form',
	'button',
	'select',
	'textarea',
	'head',
	'object',
	'video',
	'audio',
	'canvas'
]);
const BLOCK = new Set([
	'p',
	'div',
	'section',
	'article',
	'header',
	'footer',
	'main',
	'aside',
	'figure',
	'figcaption',
	'table',
	'tr',
	'dl',
	'dt',
	'dd',
	'details',
	'summary',
	'nav',
	'address'
]);

const attribute = (tag: string, name: string) => {
	const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
	return match ? decodeEntities(match[2] ?? match[3] ?? match[4] ?? '') : null;
};

/** Only links a person can follow from a terminal: http(s) and mailto. */
const followable = (href: string | null) =>
	href && /^(https?:|mailto:)/i.test(href.trim())
		? href.trim().replace(/[\s()<>]/g, encodeURIComponent)
		: null;

interface List {
	ordered: boolean;
	next: number;
}

export function htmlToMarkdown(html: string): string {
	const out: string[] = [];
	let line = '';
	const lists: List[] = [];
	let quote = 0;
	let pre = false;
	let code = false;
	let drop: string | null = null;
	let dropDepth = 0;
	const links: (string | null)[] = [];

	const prefix = () => '> '.repeat(quote);
	const indent = () => '  '.repeat(Math.max(0, lists.length - 1));
	/** A list item's indent and marker, kept apart so collapsing spaces leaves them alone. */
	let lead = '';
	const flush = () => {
		const text = line.replace(/[ \t]+/g, ' ').trim();
		if (text) out.push(`${prefix()}${lead}${text}`);
		line = '';
		lead = '';
	};
	const blank = () => {
		flush();
		if (out.length && out.at(-1) !== prefix().trimEnd()) out.push(prefix().trimEnd());
	};

	const parts = html.split(/(<!--[\s\S]*?-->|<[^>]*>)/);
	for (const part of parts) {
		if (!part) continue;
		if (part.startsWith('<!--')) continue;
		const tag = /^<\s*(\/)?\s*([a-z][a-z0-9-]*)/i.exec(part);
		if (!part.startsWith('<') || !tag) {
			if (drop) continue;
			const text = decodeEntities(part);
			if (pre) line += text;
			else if (code) line += text.replace(/\s+/g, ' ').replace(/`/g, "'");
			else line += escapeText(text.replace(/\s+/g, ' '));
			continue;
		}
		const closing = !!tag[1];
		const name = tag[2]!.toLowerCase();
		if (drop) {
			if (name === drop) dropDepth += closing ? -1 : part.endsWith('/>') ? 0 : 1;
			if (dropDepth === 0) drop = null;
			continue;
		}
		if (DROP.has(name) && !closing) {
			if (!part.endsWith('/>')) {
				drop = name;
				dropDepth = 1;
			}
			continue;
		}
		if (pre && name !== 'pre') continue;
		switch (name) {
			case 'br':
				if (pre) line += '\n';
				else {
					flush();
				}
				break;
			case 'hr':
				blank();
				out.push(`${prefix()}---`);
				blank();
				break;
			case 'h1':
			case 'h2':
			case 'h3':
			case 'h4':
			case 'h5':
			case 'h6':
				blank();
				if (!closing) line = `${'#'.repeat(Math.min(3, Number(name[1])))} `;
				else blank();
				break;
			case 'pre':
				if (!closing) {
					blank();
					pre = true;
					line = '';
				} else {
					const code = line.replace(/^\n+|\s+$/g, '');
					line = '';
					pre = false;
					const fence = code.includes('```') ? '~~~' : '```';
					out.push(
						`${prefix()}${fence}`,
						...code.split('\n').map((l) => `${prefix()}${l}`),
						`${prefix()}${fence}`
					);
					blank();
				}
				break;
			case 'code':
				code = !closing;
				line += '`';
				break;
			case 'blockquote':
				if (closing) {
					flush();
					while (quote && out.at(-1) === prefix().trimEnd()) out.pop();
					quote = Math.max(0, quote - 1);
				}
				blank();
				if (!closing) quote++;
				break;
			case 'ul':
			case 'ol':
				if (!closing) {
					if (!lists.length) blank();
					else flush();
					lists.push({ ordered: name === 'ol', next: Number(attribute(part, 'start')) || 1 });
				} else {
					flush();
					lists.pop();
					if (!lists.length) blank();
				}
				break;
			case 'li':
				flush();
				if (!closing) {
					const list = lists.at(-1);
					lead = `${indent()}${list?.ordered ? `${list.next++}.` : '-'} `;
				}
				break;
			case 'strong':
			case 'b':
				line += '**';
				break;
			case 'em':
			case 'i':
				line += '*';
				break;
			case 'a':
				if (!closing) {
					const href = followable(attribute(part, 'href'));
					links.push(href);
					if (href) line += '[';
				} else {
					const href = links.pop();
					if (href) line += `](${href})`;
				}
				break;
			case 'img': {
				const alt = attribute(part, 'alt')?.trim();
				if (alt) line += `[${escapeText(alt)}]`;
				break;
			}
			default:
				if (BLOCK.has(name)) blank();
				else if (name === 'td' || name === 'th') line += closing ? ' ' : '';
		}
	}
	flush();
	const markdown = out
		.join('\n')
		// Links left empty by dropped content.
		.replace(/\[\]\([^)]*\)/g, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	return safe(markdown);
}
