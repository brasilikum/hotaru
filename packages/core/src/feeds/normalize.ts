// Normalizing what feeds say: URLs, HTML, plain text, dates.
import { Parser } from 'htmlparser2';
import sanitizeHtml from 'sanitize-html';

/** Query parameters that only track the click. Removed from item URLs. */
const TRACKING_PARAMS = new Set([
	'fbclid',
	'gclid',
	'dclid',
	'gbraid',
	'wbraid',
	'msclkid',
	'yclid',
	'twclid',
	'igshid',
	'mc_cid',
	'mc_eid',
	'_hsenc',
	'_hsmi',
	'mkt_tok',
	'oly_anon_id',
	'oly_enc_id',
	'vero_id',
	'rb_clickid',
	'ncid',
	'sr_share'
]);

/** Resolves `url` against `base`. Returns undefined for anything that isn't an http(s) URL. */
export function absoluteUrl(url: string | null | undefined, base?: string): string | undefined {
	const trimmed = url?.trim();
	if (!trimmed) return undefined;
	try {
		const resolved = new URL(trimmed, base);
		return resolved.protocol === 'http:' || resolved.protocol === 'https:'
			? resolved.href
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * The canonical form of an item URL: absolute, without tracking parameters (`utm_*`, `fbclid`…)
 * and without the fragment. Used to find the same article again, in this source and elsewhere.
 */
export function canonicalUrl(url: string | null | undefined, base?: string): string | undefined {
	const absolute = absoluteUrl(url, base);
	if (!absolute) return undefined;
	const parsed = new URL(absolute);
	for (const key of [...parsed.searchParams.keys()]) {
		const lower = key.toLowerCase();
		if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) parsed.searchParams.delete(key);
	}
	// A hashbang is a route, not an anchor.
	if (!parsed.hash.startsWith('#!')) parsed.hash = '';
	return parsed.href;
}

/** Images that only count views: 1×1 pixels and the well-known tracking hosts. */
const TRACKER_SRC =
	/\/\/(feeds\.feedburner\.com\/~[rf]\/|feedproxy\.google\.com\/~[rf]\/|pixel\.wp\.com\/|stats\.wordpress\.com\/|[^/]*\.feedsportal\.com\/|www\.google-analytics\.com\/)/i;

/**
 * Hosts whose players may be embedded. Every other iframe is dropped. YouTube players are moved
 * to youtube-nocookie.com, the only YouTube host the app's Content-Security-Policy allows.
 */
const EMBED_HOSTS = ['www.youtube-nocookie.com', 'player.vimeo.com'];
const YOUTUBE_EMBED = /^https:\/\/(?:www\.|m\.)?youtube\.com\/embed\//;

/** WordPress and Twemoji emoji images: kept as the character in their alt text. */
const EMOJI_IMAGE = /s\.w\.org\/images\/core\/emoji|twemoji|\/emoji\/|class="[^"]*\bemoji\b/i;

/** Replaces emoji images with their alt text, so they read as text and not as a figure. */
function emojiAsText(html: string): string {
	if (!/emoji/i.test(html)) return html;
	return html.replace(/<img\b[^>]*>/gi, (tag) => {
		if (!EMOJI_IMAGE.test(tag)) return tag;
		const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
		return alt ? (alt[1] ?? alt[2] ?? '') : tag;
	});
}

/**
 * Makes feed HTML safe and self-contained: only content tags remain (no scripts, styles,
 * classes, event handlers or forms), relative links and images point at the original site,
 * lazy-loaded images get their real source, and tracking pixels go. Returns undefined when
 * nothing is left.
 *
 * Images keep `src` only, not `srcset`: the reader shows one size, and real-world srcsets
 * are often malformed (unencoded spaces in WordPress file names). A `<picture>` becomes its
 * `<img>` fallback. Empty paragraphs go, and emoji images become their character.
 */
export function cleanHtml(html: string | null | undefined, base?: string): string | undefined {
	if (!html?.trim()) return undefined;
	const resolveAttribute = (attribs: Record<string, string>, name: string) => {
		const value = attribs[name];
		if (value === undefined) return;
		const absolute = absoluteUrl(value, base);
		if (absolute) attribs[name] = absolute;
		else delete attribs[name];
	};

	const cleaned = sanitizeHtml(emojiAsText(html), {
		allowedTags: [
			...sanitizeHtml.defaults.allowedTags,
			'img',
			'source',
			'figure',
			'figcaption',
			'video',
			'audio',
			'iframe',
			'del',
			'ins',
			'sup',
			'sub'
		],
		allowedAttributes: {
			a: ['href', 'title'],
			img: ['src', 'alt', 'title', 'width', 'height'],
			source: ['src', 'type'],
			video: ['src', 'poster', 'controls', 'width', 'height'],
			audio: ['src', 'controls'],
			iframe: ['src', 'width', 'height', 'allowfullscreen', 'allow', 'referrerpolicy', 'title'],
			ol: ['start', 'reversed'],
			td: ['colspan', 'rowspan'],
			th: ['colspan', 'rowspan', 'scope'],
			abbr: ['title'],
			time: ['datetime']
		},
		allowedSchemes: ['http', 'https', 'mailto'],
		allowedSchemesByTag: { img: ['http', 'https'], source: ['http', 'https'] },
		allowProtocolRelative: false,
		allowedIframeHostnames: EMBED_HOSTS,
		nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'template', 'svg'],
		transformTags: {
			a: (tagName, attribs) => {
				resolveAttribute(attribs, 'href');
				return { tagName, attribs };
			},
			img: (tagName, attribs) => {
				// Lazy loading: the real image is in a data attribute, src is a placeholder or a
				// blurred preview.
				const lazy = attribs['data-src'] ?? attribs['data-lazy-src'] ?? attribs['data-original'];
				if (lazy && !lazy.startsWith('data:')) attribs.src = lazy;
				// No src at all, only a srcset: take its first candidate.
				const srcset = attribs.srcset ?? attribs['data-srcset'] ?? attribs['data-lazy-srcset'];
				if ((!attribs.src || attribs.src.startsWith('data:')) && srcset) {
					attribs.src = srcset.split(/\s+\d+(?:\.\d+)?[wx]\s*(?:,|$)/)[0]!.trim();
				}
				resolveAttribute(attribs, 'src');
				return { tagName, attribs };
			},
			source: (tagName, attribs) => {
				resolveAttribute(attribs, 'src');
				return { tagName, attribs };
			},
			video: (tagName, attribs) => {
				resolveAttribute(attribs, 'src');
				resolveAttribute(attribs, 'poster');
				return { tagName, attribs };
			},
			audio: (tagName, attribs) => {
				resolveAttribute(attribs, 'src');
				return { tagName, attribs };
			},
			iframe: (tagName, attribs) => {
				resolveAttribute(attribs, 'src');
				if (attribs.src)
					attribs.src = attribs.src.replace(
						YOUTUBE_EMBED,
						'https://www.youtube-nocookie.com/embed/'
					);
				// What a player needs, and no more, whatever the feed asked for. YouTube refuses to
				// play without the page's origin.
				return {
					tagName,
					attribs: {
						src: attribs.src ?? '',
						...(attribs.width && { width: attribs.width }),
						...(attribs.height && { height: attribs.height }),
						title: attribs.title || 'Embedded video',
						allow: 'encrypted-media; fullscreen; picture-in-picture',
						allowfullscreen: '',
						referrerpolicy: 'strict-origin-when-cross-origin'
					}
				};
			}
		},
		exclusiveFilter: (frame) => {
			if (frame.tag === 'iframe' && !frame.attribs.src) return true;
			// A <picture>'s sources only have a srcset, which isn't kept.
			if (frame.tag === 'source' && !frame.attribs.src) return true;
			// Spacers: paragraphs with nothing in them but whitespace or a line break.
			if (frame.tag === 'p' && !frame.text.replace(/&nbsp;|\u00a0/g, '').trim()) {
				return !frame.mediaChildren.length;
			}
			if (frame.tag === 'img') {
				const { src, width, height } = frame.attribs;
				if (!src) return true;
				if (TRACKER_SRC.test(src)) return true;
				if (width === '1' && height === '1') return true;
			}
			// FeedBurner's share links ("feedflare").
			if (frame.tag === 'a' && frame.attribs.href && TRACKER_SRC.test(frame.attribs.href)) {
				return !frame.text.trim();
			}
			return false;
		}
	}).trim();
	return cleaned || undefined;
}

const BLOCK_TAGS = new Set([
	'p',
	'div',
	'br',
	'li',
	'ul',
	'ol',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'blockquote',
	'pre',
	'tr',
	'td',
	'th',
	'figure',
	'figcaption',
	'section',
	'article',
	'header',
	'footer',
	'hr',
	'table'
]);
const SKIPPED_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head', 'title']);

/** The text of an HTML fragment: entities decoded, scripts dropped, whitespace collapsed. */
export function htmlToText(html: string | null | undefined): string {
	if (!html) return '';
	if (!/[<&]/.test(html)) return html.replace(/\s+/g, ' ').trim();
	let text = '';
	let skipping = 0;
	const parser = new Parser(
		{
			onopentagname(name) {
				if (SKIPPED_TAGS.has(name)) skipping++;
				else if (BLOCK_TAGS.has(name)) text += ' ';
			},
			onclosetag(name) {
				if (SKIPPED_TAGS.has(name)) skipping = Math.max(0, skipping - 1);
				else if (BLOCK_TAGS.has(name)) text += ' ';
			},
			ontext(data) {
				if (!skipping) text += data;
			}
		},
		{ decodeEntities: true }
	);
	parser.write(html);
	parser.end();
	return text.replace(/\s+/g, ' ').trim();
}

export const EXCERPT_LENGTH = 300;

/** Plain text, cut at a word boundary to at most `max` characters, with an ellipsis if cut. */
export function truncate(text: string, max = EXCERPT_LENGTH): string {
	if (text.length <= max) return text;
	const cut = text.slice(0, max - 1);
	const space = cut.lastIndexOf(' ');
	return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/, '')}…`;
}

/** Time zone names that `Date.parse` doesn't know, as offsets. */
const ZONES: Record<string, string> = {
	UT: '+0000',
	UTC: '+0000',
	GMT: '+0000',
	Z: '+0000',
	WET: '+0000',
	WEST: '+0100',
	BST: '+0100',
	IST: '+0530',
	CET: '+0100',
	MEZ: '+0100',
	CEST: '+0200',
	MESZ: '+0200',
	EET: '+0200',
	EEST: '+0300',
	MSK: '+0300',
	JST: '+0900',
	KST: '+0900',
	AEST: '+1000',
	AEDT: '+1100',
	NZST: '+1200',
	NZDT: '+1300',
	EST: '-0500',
	EDT: '-0400',
	CST: '-0600',
	CDT: '-0500',
	MST: '-0700',
	MDT: '-0600',
	PST: '-0800',
	PDT: '-0700',
	AKST: '-0900',
	AKDT: '-0800',
	HST: '-1000'
};

/** German and French month names, which some feeds use in RFC 822 dates. */
const MONTHS: Record<string, string> = {
	jan: 'Jan',
	januar: 'Jan',
	janv: 'Jan',
	feb: 'Feb',
	februar: 'Feb',
	févr: 'Feb',
	mär: 'Mar',
	märz: 'Mar',
	mrz: 'Mar',
	mars: 'Mar',
	avr: 'Apr',
	mai: 'May',
	juin: 'Jun',
	juni: 'Jun',
	juil: 'Jul',
	juli: 'Jul',
	aoû: 'Aug',
	okt: 'Oct',
	oktober: 'Oct',
	dez: 'Dec',
	dezember: 'Dec',
	déc: 'Dec'
};

/** Earliest date taken at face value. Anything before is a placeholder like 1970-01-01. */
const EARLIEST = Date.UTC(1995, 0, 1);

/**
 * Parses the dates feeds actually write: RFC 822 with or without the weekday, named time
 * zones (CEST, PST…), German month names, ISO 8601 with or without a zone (no zone: UTC),
 * and "2026-11-10 10:00:00". Returns undefined for anything else, and for dates before 1995.
 */
export function parseDate(value: string | null | undefined): Date | undefined {
	let text = value?.trim();
	if (!text) return undefined;

	// ISO 8601 without a zone is local time in JavaScript; feeds mean UTC.
	const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?(.*)$/.exec(text);
	if (iso) {
		const [, date, time = '00:00:00', zone = ''] = iso;
		const named = ZONES[zone.trim().toUpperCase()];
		const offset = named ?? zone.trim();
		return valid(Date.parse(`${date}T${time}${offset ? isoOffset(offset) : 'Z'}`));
	}

	text = text
		.replace(/^[^\d,]*,\s*/, '') // weekday, in any language
		.replace(/\b([A-Za-zÀ-ÿ]{3,9})\.?(?=\s+\d{4})/, (name) => {
			const key = name.replace('.', '').toLowerCase();
			return MONTHS[key] ?? name;
		})
		.replace(
			/\b(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/,
			(_, sign: string, h: string, m = '00') => `${sign}${h.padStart(2, '0')}${m}`
		)
		.replace(/\b([A-Z]{1,5})$/, (zone) => ZONES[zone] ?? zone);
	return valid(Date.parse(text));
}

/** "+0100", "+01", "+01:00" → "+01:00". */
function isoOffset(offset: string): string {
	const match = /^([+-])(\d{2}):?(\d{2})?$/.exec(offset);
	return match ? `${match[1]}${match[2]}:${match[3] ?? '00'}` : offset;
}

function valid(time: number): Date | undefined {
	return Number.isNaN(time) || time < EARLIEST ? undefined : new Date(time);
}

/** Smallest stated width or height of an image that can stand for an item (SI-527). */
const MIN_IMAGE_SIDE = 120;

/** Images in content that never stand for the item: trackers, emoji, avatars, share buttons. */
const NOT_A_PICTURE =
	/feeds\.feedburner\.com|feedsportal|doubleclick|pixel|tracking|\/stats?\/|gravatar\.com|\/avatar|s\.w\.org\/images\/core\/emoji|\/emoji\/|wp\.com\/latex|\/share[-_]|\/icons?\/|badge|\.svg(\?|$)/i;

/**
 * The first image in (cleaned) content that can stand for the item: one whose stated size, if
 * any, is at least 120 px on both sides, and that isn't a tracker, emoji or button. The second
 * choice for an item's image, after the feed's own media (SI-527).
 */
export function firstContentImage(html: string | null | undefined): string | undefined {
	if (!html || !html.includes('<img')) return undefined;
	let found: string | undefined;
	const parser = new Parser({
		onopentag(name, attribs) {
			if (found || name !== 'img' || !attribs.src) return;
			const side = (value: string | undefined) => (value ? parseInt(value, 10) : NaN);
			const width = side(attribs.width);
			const height = side(attribs.height);
			if (width < MIN_IMAGE_SIDE || height < MIN_IMAGE_SIDE) return;
			if (NOT_A_PICTURE.test(attribs.src) || attribs.src.startsWith('data:')) return;
			found = attribs.src;
			parser.pause();
		}
	});
	parser.write(html);
	parser.end();
	return found;
}
