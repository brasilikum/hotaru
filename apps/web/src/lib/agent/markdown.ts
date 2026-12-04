/**
 * The agent's answers as a little Markdown (SI-584): paragraphs, line breaks, bold, italics,
 * inline code, code blocks, lists and links. Nothing else becomes markup: raw HTML shows as the
 * text it is, an image as its alt text, a heading as a bold line, a table as its source. The
 * output then goes through sanitize-html with only those tags, so a trick that gets past the
 * parser still can't add a script, a handler or a `javascript:` link. Your own messages and the
 * views stay plain text (views.md). docs/chat.md
 */
import { Marked, type Tokens } from 'marked';
import sanitizeHtml from 'sanitize-html';

const escape = (text: string) =>
	text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');

/** Source text as it was written, with its line breaks. */
const asText = (raw: string) => `<p>${escape(raw.trim()).replaceAll('\n', '<br>')}</p>\n`;

const SCHEMES = ['http:', 'https:', 'mailto:'];

/**
 * Where a link may go: a path for one into the app (it opens in place), the full URL for one
 * elsewhere, or null for anything but http, https and mailto.
 */
export function linkTarget(
	href: string,
	origin: string
): { href: string; internal: boolean } | null {
	let url: URL;
	try {
		url = new URL(href, origin);
	} catch {
		return null;
	}
	if (!SCHEMES.includes(url.protocol)) return null;
	if (url.origin === origin) return { href: url.pathname + url.search + url.hash, internal: true };
	return { href: url.href, internal: false };
}

function parser(origin: string) {
	return new Marked({
		gfm: true,
		breaks: true,
		// No "Text\n---" headings: while an answer is written, a list's first "-" would make the
		// line above it bold for a moment. undefined is no match (false would mean marked's own).
		tokenizer: { lheading: () => undefined },
		renderer: {
			html: (token: Tokens.HTML | Tokens.Tag) =>
				'block' in token && token.block ? asText(token.text) : escape(token.text),
			image: ({ text }) => escape(text),
			heading({ tokens }) {
				return `<p><strong>${this.parser.parseInline(tokens)}</strong></p>\n`;
			},
			blockquote({ tokens }) {
				return this.parser.parse(tokens);
			},
			hr: () => '',
			table: (token: Tokens.Table) => asText(token.raw),
			del({ tokens }) {
				return this.parser.parseInline(tokens);
			},
			checkbox: ({ checked }) => (checked ? '[x] ' : '[ ] '),
			link({ href, tokens }) {
				const text = this.parser.parseInline(tokens);
				const target = linkTarget(href, origin);
				if (!target) return text;
				const where = escape(target.href);
				return target.internal
					? `<a href="${where}">${text}</a>`
					: `<a href="${where}" target="_blank" rel="noopener noreferrer nofollow">${text}</a>`;
			}
		}
	});
}

const SANITIZE: sanitizeHtml.IOptions = {
	allowedTags: ['p', 'br', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'a'],
	allowedAttributes: { a: ['href', 'target', 'rel'], ol: ['start'] },
	allowedSchemes: ['http', 'https', 'mailto'],
	allowedSchemesAppliedToAttributes: ['href'],
	allowProtocolRelative: false,
	// A new tab never gets the opener or the referrer, whoever wrote the link.
	transformTags: {
		a: (tagName, attribs) => ({
			tagName,
			attribs: attribs.target
				? { ...attribs, target: '_blank', rel: 'noopener noreferrer nofollow' }
				: attribs
		})
	},
	// Anything left over shows as text instead of disappearing.
	disallowedTagsMode: 'escape'
};

const parsers = new Map<string, Marked>();

/**
 * Safe HTML for an agent's answer. `origin` is the app's (`page.url.origin`): links there stay in
 * the app, others open in a new tab.
 */
export function renderMarkdown(text: string, origin: string): string {
	let marked = parsers.get(origin);
	if (!marked) parsers.set(origin, (marked = parser(origin)));
	return sanitize(marked.parse(text, { async: false }));
}

/** Only the tags and links an answer may have; the rest is escaped. Exported for its tests. */
export const sanitize = (html: string) => sanitizeHtml(html, SANITIZE);
