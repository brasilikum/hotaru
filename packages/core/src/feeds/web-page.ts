// A web page as a source type (SI-556), for sites without a feed. A recipe of CSS selectors says
// where the page lists its posts and which part of a post is the title, the link, the date…
// An AI model proposes the recipe once (services/web-recipes.ts); fetches only apply it, with no
// AI call. A page that lists nothing (a single page) is watched for changes instead: each change
// becomes an item with what was added and removed. docs/source-types.md#web-pages
import { createHash } from 'node:crypto';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { sources } from '../db/schema.ts';
import { DiscoveryError } from './discover.ts';
import { FeedFetchError } from './http.ts';
import { cleanHtml, htmlToText, parseDate } from './normalize.ts';
import { normalizeEntries, textToHtml, type RawEntry } from './parse.ts';
import { fetchThroughPool, type FeedResult, type FetchFeedOptions } from './refresh.ts';

/** The parts of a listed post a recipe can point to. `title` or `url` must be found. */
export const RECIPE_FIELDS = ['title', 'url', 'date', 'summary', 'image', 'author'] as const;
export type RecipeField = (typeof RECIPE_FIELDS)[number];

/**
 * How to read a web page.
 *
 * `list`: `item` selects each post on the page; the fields are selectors inside a post. A field
 * may end in `@attribute` to read an attribute instead of the text (`time@datetime`). A missing
 * field has a default: the link is the post's first link, the title its first heading or that
 * link's text, the date the first `<time>`. A given selector is strict: a post whose title
 * selector finds nothing is left out (a category tile, an ad), and one whose link selector
 * finds nothing has no link.
 *
 * `page`: the page is watched for changes. `content` selects the part to watch; missing, the
 * main text as a reader view finds it.
 */
export type WebRecipe =
	| { mode: 'list'; item: string; fields: Partial<Record<RecipeField, string>> }
	| { mode: 'page'; content?: string };

/** Longest selector accepted. */
const MAX_SELECTOR = 300;
const MAX_PAGE_BYTES = 5 * 1024 * 1024;
/** Text kept to compare the next fetch with, in characters. */
const MAX_SNAPSHOT_CHARS = 100_000;
/** Lines a diff compares at most; longer pages compare their beginning. */
const MAX_DIFF_LINES = 3000;
/** Added and removed lines shown in a change item, each. */
const MAX_CHANGE_LINES = 60;

export const HTML_ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1';

/** linkedom's elements, typed loosely: only what the recipe needs. */
type Element = {
	tagName: string;
	textContent: string | null;
	innerHTML: string;
	getAttribute(name: string): string | null;
	querySelector(selector: string): Element | null;
	querySelectorAll(selector: string): Iterable<Element> & { length: number };
};
type Document = Element & { title?: string; documentElement: Element; body: Element | null };

/** A page parsed into a DOM. */
export function parsePage(html: string): Document {
	return parseHTML(html).document as unknown as Document;
}

/** Throws DiscoveryError when a selector isn't valid CSS or is too long. */
function checkSelector(label: string, selector: string): string {
	if (selector.length > MAX_SELECTOR)
		throw new DiscoveryError(`The selector for ${label} is too long.`);
	const [css] = splitAttribute(selector);
	if (!css && !selector.startsWith('@'))
		throw new DiscoveryError(`The selector for ${label} is empty.`);
	try {
		if (css) parsePage('<p></p>').querySelectorAll(css);
	} catch {
		throw new DiscoveryError(`The selector for ${label} isn’t valid CSS: ${selector}`);
	}
	return selector;
}

/** `a.more@href` → [`a.more`, `href`]; `@href` (the post itself) → [``, `href`]. */
function splitAttribute(selector: string): [string, string | undefined] {
	const match = /^(.*?)@([a-z][\w:-]*)$/i.exec(selector.trim());
	return match ? [match[1]!.trim(), match[2]!.toLowerCase()] : [selector.trim(), undefined];
}

/**
 * Checks and tidies a recipe: trimmed selectors, empty fields left out, every selector valid
 * CSS. Throws DiscoveryError with a message for people.
 */
export function normalizeRecipe(input: {
	mode?: string | null;
	item?: string | null;
	content?: string | null;
	fields?: Partial<Record<string, string | null | undefined>> | null;
}): WebRecipe {
	if (input.mode === 'page') {
		const content = input.content?.trim();
		return content
			? { mode: 'page', content: checkSelector('the content', content) }
			: { mode: 'page' };
	}
	if (input.mode !== 'list') throw new DiscoveryError('A recipe’s mode is “list” or “page”.');
	const item = input.item?.trim();
	if (!item) throw new DiscoveryError('Enter the selector of a post on the page.');
	const fields: Partial<Record<RecipeField, string>> = {};
	for (const field of RECIPE_FIELDS) {
		const selector = input.fields?.[field]?.trim();
		if (selector) fields[field] = checkSelector(field, selector);
	}
	return { mode: 'list', item: checkSelector('the posts', item), fields };
}

/** The recipe in a source's config, or undefined if it has none (or a broken one). */
export function recipeOf(config: Record<string, unknown>): WebRecipe | undefined {
	const recipe = config.recipe as WebRecipe | undefined;
	if (recipe?.mode === 'page') return recipe;
	if (recipe?.mode === 'list' && typeof recipe.item === 'string' && recipe.fields) return recipe;
	return undefined;
}

/** The source URL's fragment that tells recipes of one page apart (SI-572). */
const RECIPE_FRAGMENT = 'hotaru-recipe=';

/**
 * The source URL of a page with a recipe: the page's address, with a fragment that stands for
 * the recipe. Sources are shared by URL, so two accounts that read one page differently get two
 * sources, and the same recipe is one, fetched once. Fragments never reach the server.
 */
export function webSourceUrl(url: string, recipe: WebRecipe): string {
	const address = new URL(url);
	address.hash = '';
	const canonical =
		recipe.mode === 'page'
			? ['page', recipe.content ?? '']
			: ['list', recipe.item, RECIPE_FIELDS.map((f) => recipe.fields[f] ?? '')];
	const hash = createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 12);
	return `${address.href}#${RECIPE_FRAGMENT}${hash}`;
}

/** The page's address: the source URL without the recipe's fragment. */
export function webRequestUrl(sourceUrl: string): string {
	const address = new URL(sourceUrl);
	address.hash = '';
	return address.href;
}

/**
 * A web source's earlier URLs (`config.previousUrls`, from permanent redirects) for a recipe: the
 * same pages with the recipe's fragment. Kept with an old recipe's fragment, they would let a
 * follow with that old recipe find a source that reads the page differently now.
 */
export function previousUrlsFor(
	config: Record<string, unknown>,
	recipe: WebRecipe,
	current: string
): string[] | undefined {
	if (!Array.isArray(config.previousUrls)) return undefined;
	const urls = config.previousUrls
		.filter((u): u is string => typeof u === 'string' && URL.canParse(u))
		.map((u) => webSourceUrl(u, recipe));
	return [...new Set(urls)].filter((u) => u !== current);
}

/**
 * Gives web page sources from before SI-572, whose URL is the page alone, the URL their recipe
 * makes. Runs at start; once done, it finds nothing. A source whose recipe URL is taken already
 * (it can't be, unless rows were edited by hand) keeps its URL.
 */
export function upgradeWebSourceUrls(db: Db): number {
	const legacy = db
		.select({ id: sources.id, url: sources.url, config: sources.config })
		.from(sources)
		.where(and(eq(sources.type, 'web'), sql`instr(${sources.url}, '#') = 0`))
		.all();
	let upgraded = 0;
	for (const source of legacy) {
		const recipe = recipeOf(source.config);
		if (!recipe) continue;
		const url = webSourceUrl(source.url, recipe);
		const previousUrls = previousUrlsFor(source.config, recipe, url);
		const result = db
			.update(sources)
			.set({ url, ...(previousUrls ? { config: { ...source.config, previousUrls } } : {}) })
			.where(
				and(
					eq(sources.id, source.id),
					sql`not exists (select 1 from ${sources} taken where taken.type = 'web' and taken.url = ${url})`
				)
			)
			.run();
		upgraded += result.changes;
	}
	return upgraded;
}

/** What the source's config keeps between fetches of a watched page. */
interface Snapshot {
	hash: string;
	text: string;
}

/** Why the recipe stopped working, kept in the source's config until a fetch works again. */
export const RECIPE_BROKEN = 'recipeBroken';

/**
 * Fetches a web page source and reads it with its recipe. Throws FeedFetchError: `not_feed`
 * when the address isn't a web page, `mapping` when the recipe finds no posts (the layout
 * changed): the recipe is broken then.
 */
export async function fetchWebPage(
	source: {
		url: string;
		config: Record<string, unknown>;
		etag?: string | null;
		lastModified?: string | null;
	},
	options: FetchFeedOptions = {}
): Promise<FeedResult> {
	const recipe = recipeOf(source.config);
	if (!recipe) throw new FeedFetchError('mapping', 'The source has no recipe.');
	const document = await fetchThroughPool(webRequestUrl(source.url), {
		...options,
		// A broken recipe is checked again in full, not answered with a 304 for the old page.
		etag: source.config[RECIPE_BROKEN] ? undefined : (source.etag ?? undefined),
		lastModified: source.config[RECIPE_BROKEN] ? undefined : (source.lastModified ?? undefined),
		maxBytes: MAX_PAGE_BYTES,
		headers: { accept: HTML_ACCEPT }
	});
	// A moved page keeps its recipe: the fragment goes along.
	const permanentUrl = document.permanentUrl
		? `${webRequestUrl(document.permanentUrl)}${new URL(source.url).hash}`
		: undefined;
	if (document.status === 'not_modified') {
		return { status: 'not_modified', finalUrl: document.finalUrl, permanentUrl };
	}
	if (!/html/i.test(document.contentType)) {
		throw new FeedFetchError('not_page', 'The address isn’t a web page.');
	}
	const fetchedAt = options.now?.() ?? new Date();
	const page = readWebPage(document.body, recipe, {
		pageUrl: document.finalUrl,
		fetchedAt,
		previous: snapshotOf(source.config)
	});
	return {
		status: 'ok',
		feed: {
			format: 'web',
			title: page.title,
			siteUrl: new URL(document.finalUrl).origin + '/',
			items: page.items
		},
		finalUrl: document.finalUrl,
		permanentUrl,
		etag: document.etag,
		lastModified: document.lastModified,
		state: page.snapshot ? { snapshot: page.snapshot } : undefined
	};
}

function snapshotOf(config: Record<string, unknown>): Snapshot | undefined {
	const snapshot = config.snapshot as Snapshot | undefined;
	return typeof snapshot?.hash === 'string' && typeof snapshot.text === 'string'
		? snapshot
		: undefined;
}

export interface ReadPage {
	title?: string;
	items: ReturnType<typeof normalizeEntries>;
	/** Posts the recipe found, before normalizing. */
	listed: number;
	/** A watched page's text now, to keep for the next fetch. */
	snapshot?: Snapshot;
}

/**
 * Reads a page with a recipe. A list gives its posts; a watched page gives one item when its
 * text changed since `previous`, none on the first look. Throws FeedFetchError `mapping` when
 * the recipe finds nothing.
 */
export function readWebPage(
	html: string,
	recipe: WebRecipe,
	{ pageUrl, fetchedAt, previous }: { pageUrl: string; fetchedAt: Date; previous?: Snapshot }
): ReadPage {
	const document = parsePage(html);
	const title = pageTitle(document, pageUrl);
	if (recipe.mode === 'page') {
		const text = watchedText(document, recipe.content, pageUrl);
		if (!text) {
			throw new FeedFetchError(
				'mapping',
				recipe.content
					? `The recipe finds nothing at ${recipe.content} on the page any more. Its layout may have changed.`
					: 'The page has no text to watch.'
			);
		}
		const snapshot = { hash: hashText(text), text };
		if (!previous || previous.hash === snapshot.hash)
			return { title, items: [], listed: 0, snapshot };
		const change = changeEntry(previous.text, text, {
			title,
			pageUrl,
			hash: snapshot.hash,
			fetchedAt
		});
		return { title, items: normalizeEntries([change], pageUrl, fetchedAt), listed: 1, snapshot };
	}

	const posts = [...document.querySelectorAll(recipe.item)];
	const entries = posts
		.map((post) => entryOf(post, recipe.fields))
		.filter((e) => (recipe.fields.title ? e.title : e.title || e.link));
	if (!entries.length) {
		throw new FeedFetchError(
			'mapping',
			posts.length
				? `The recipe finds ${posts.length} posts on the page, but none with ${recipe.fields.title ? 'a title' : 'a title or a link'}. Its layout may have changed.`
				: `The recipe finds no posts at ${recipe.item} on the page any more. Its layout may have changed.`
		);
	}
	return { title, items: normalizeEntries(entries, pageUrl, fetchedAt), listed: posts.length };
}

function pageTitle(document: Document, pageUrl: string): string {
	const og = document
		.querySelector('meta[property="og:site_name"]')
		?.getAttribute('content')
		?.trim();
	const title = (document.querySelector('title')?.textContent ?? '').replace(/\s+/g, ' ').trim();
	return og || title || new URL(pageUrl).host;
}

/** One field of a post: an attribute (`@href`), else the element's text or HTML. */
function read(
	post: Element,
	selector: string | undefined,
	as: 'text' | 'html' = 'text'
): { value?: string; element?: Element } {
	if (!selector) return {};
	const [css, attribute] = splitAttribute(selector);
	let element: Element | null;
	try {
		element = css ? post.querySelector(css) : post;
	} catch {
		return {};
	}
	if (!element) return {};
	if (attribute) return { value: element.getAttribute(attribute)?.trim() || undefined, element };
	const value =
		as === 'html' ? element.innerHTML : (element.textContent ?? '').replace(/\s+/g, ' ');
	return { value: value.trim() || undefined, element };
}

const LINK_ATTRIBUTES = ['href', 'data-href'];
const IMAGE_ATTRIBUTES = [
	'src',
	'data-src',
	'data-lazy-src',
	'srcset',
	'data-srcset',
	'content',
	'href'
];
const DATE_ATTRIBUTES = ['datetime', 'content', 'title'];

function firstAttribute(element: Element | undefined | null, names: string[]): string | undefined {
	for (const name of names) {
		const value = element?.getAttribute(name)?.trim();
		// srcset: the first candidate's address.
		if (value) return name.endsWith('srcset') ? value.split(/\s+/)[0] : value;
	}
	return undefined;
}

function entryOf(post: Element, fields: Partial<Record<RecipeField, string>>): RawEntry {
	// The link: the field's element's href, else the post itself if it's a link, else its first link.
	const linkField = read(post, fields.url);
	// A selector that was given and finds nothing gives no link: no guessing then.
	const linkElement = fields.url
		? linkField.element
		: post.tagName.toLowerCase() === 'a'
			? post
			: post.querySelector('a[href]');
	const link =
		(splitAttribute(fields.url ?? '')[1] ? linkField.value : undefined) ??
		firstAttribute(linkElement, LINK_ATTRIBUTES);

	const titleField = read(post, fields.title);
	const title =
		titleField.value ??
		(!fields.title
			? (post.querySelector('h1, h2, h3, h4')?.textContent ?? linkElement?.textContent ?? '')
					.replace(/\s+/g, ' ')
					.trim() || undefined
			: undefined);

	const dateField = read(post, fields.date ?? 'time');
	const date = splitAttribute(fields.date ?? '')[1]
		? dateField.value
		: (firstAttribute(dateField.element, DATE_ATTRIBUTES) ?? dateField.value);

	const imageField = read(post, fields.image);
	const image = splitAttribute(fields.image ?? '')[1]
		? imageField.value
		: firstAttribute(imageField.element, IMAGE_ATTRIBUTES);

	const summary = read(post, fields.summary, 'html').value;
	return {
		link,
		title,
		titleIsHtml: false,
		author: read(post, fields.author).value,
		summary: summary && htmlToText(summary) ? summary : undefined,
		published: postDate(date),
		image,
		media: []
	};
}

/**
 * A date as pages write it, made readable for parseDate(): "2026-11-16 00:00:00 +0000 UTC" (an
 * offset and a zone name), "06.11.2026" (day first, as in German), and dates without a time
 * ("Nov 6, 2026"), which mean that day, not midnight where the server is.
 */
export function postDate(value: string | undefined): string | undefined {
	let text = value?.replace(/\s+/g, ' ').trim();
	if (!text) return undefined;
	text = text.replace(/([+-]\d{2}:?\d{2})\s+[A-Z]{2,5}$/, '$1');
	const dotted = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/.exec(text);
	if (dotted) return `${dotted[3]}-${dotted[2]!.padStart(2, '0')}-${dotted[1]!.padStart(2, '0')}`;
	if (/\d:\d/.test(text) || /^\d{4}-\d{2}-\d{2}/.test(text)) return text;
	const local = parseDate(text);
	return local
		? new Date(Date.UTC(local.getFullYear(), local.getMonth(), local.getDate())).toISOString()
		: text;
}

/** Block elements: each starts a new line of the watched text. */
const BLOCKS =
	/<\/?(?:p|div|section|article|li|ul|ol|h[1-6]|tr|table|blockquote|pre|br|hr|dd|dt|figure|figcaption|header|footer|main)\b[^>]*>/gi;

/** The text of the part of the page that is watched, one line per block. */
function watchedText(document: Document, selector: string | undefined, pageUrl: string): string {
	let html: string | undefined;
	if (selector) {
		const [css] = splitAttribute(selector);
		const found = css ? [...document.querySelectorAll(css)] : [];
		html = found.length ? found.map((element) => element.innerHTML).join('\n') : undefined;
		if (!html) return '';
	} else {
		try {
			const article = new Readability(
				parsePage(document.documentElement.innerHTML) as unknown as ConstructorParameters<
					typeof Readability
				>[0],
				{ charThreshold: 200 }
			).parse();
			html = article?.content ?? undefined;
		} catch {
			html = undefined;
		}
		html ??= document.body?.innerHTML ?? '';
	}
	const cleaned = cleanHtml(html, pageUrl) ?? '';
	return textLines(cleaned).join('\n').slice(0, MAX_SNAPSHOT_CHARS);
}

/** Cleaned HTML as lines of text, empty ones left out. */
function textLines(html: string): string[] {
	return html
		.replace(BLOCKS, '\n')
		.split('\n')
		.map((line) => htmlToText(line).replace(/\s+/g, ' ').trim())
		.filter(Boolean);
}

function hashText(text: string): string {
	return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** What changed between two versions of a watched page, as lines added and removed. */
export function diffLines(
	before: string[],
	after: string[]
): { added: string[]; removed: string[] } {
	const a = before.slice(0, MAX_DIFF_LINES);
	const b = after.slice(0, MAX_DIFF_LINES);
	// Longest common subsequence, by rows; pages are a few hundred lines.
	const rows = a.length + 1;
	const cols = b.length + 1;
	const table = new Uint16Array(rows * cols);
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			table[i * cols + j] =
				a[i] === b[j]
					? table[(i + 1) * cols + j + 1]! + 1
					: Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!);
	const added: string[] = [];
	const removed: string[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) {
			i++;
			j++;
		} else if (table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!) removed.push(a[i++]!);
		else added.push(b[j++]!);
	}
	removed.push(...a.slice(i));
	added.push(...b.slice(j));
	return { added, removed };
}

/** Whether an item is a watched page's change, not a post. */
export const isPageChange = (item: { guid: string }) => item.guid.startsWith(CHANGE_GUID);
const CHANGE_GUID = 'change:';

/** A change of a watched page as an entry: its title, and what was added and removed. */
function changeEntry(
	before: string,
	after: string,
	{
		title,
		pageUrl,
		hash,
		fetchedAt
	}: { title: string; pageUrl: string; hash: string; fetchedAt: Date }
): RawEntry {
	const { added, removed } = diffLines(before.split('\n'), after.split('\n'));
	const lines = (list: string[], tag: 'ins' | 'del') => {
		const shown = list
			.slice(0, MAX_CHANGE_LINES)
			.map((line) => `<p><${tag}>${textToHtml(line).slice(3, -4)}</${tag}></p>`);
		if (list.length > MAX_CHANGE_LINES)
			shown.push(`<p>… and ${list.length - MAX_CHANGE_LINES} more lines.</p>`);
		return shown.join('');
	};
	const parts: string[] = [];
	if (added.length) parts.push(`<h3>Added</h3>${lines(added, 'ins')}`);
	if (removed.length) parts.push(`<h3>Removed</h3>${lines(removed, 'del')}`);
	if (!parts.length) parts.push('<p>The page changed only in its order.</p>');
	const first = added[0] ?? removed[0];
	return {
		guid: `${CHANGE_GUID}${hash}`,
		link: pageUrl,
		title: `${title} changed${first ? `: ${first.length > 80 ? `${first.slice(0, 79)}…` : first}` : ''}`,
		titleIsHtml: false,
		content: parts.join(''),
		published: fetchedAt.toISOString(),
		media: []
	};
}

/**
 * Flags a source's recipe as broken, with why, or clears the flag (`null`). The Sources page
 * shows the flag and offers to make a new recipe.
 */
export function flagRecipe(db: Db, sourceId: string, broken: string | null): void {
	db.update(sources)
		.set({
			config:
				broken === null
					? sql`json_remove(${sources.config}, ${`$.${RECIPE_BROKEN}`})`
					: sql`json_set(${sources.config}, ${`$.${RECIPE_BROKEN}`}, ${broken})`
		})
		.where(
			and(
				eq(sources.id, sourceId),
				broken === null
					? sql`json_extract(${sources.config}, ${`$.${RECIPE_BROKEN}`}) is not null`
					: undefined
			)
		)
		.run();
}
