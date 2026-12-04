// Making a web page's recipe with AI (SI-556): one model call reads a simplified copy of the
// page and proposes CSS selectors. The recipe is checked against the page, and the model gets
// one more try with what went wrong. Fetches then only apply the recipe. docs/source-types.md#web-pages
import { and, eq, gte, sql } from 'drizzle-orm';
import type { AiClient, ChatRequest } from '../ai/openrouter.ts';
import type { Db } from '../db/client.ts';
import { aiCalls } from '../db/schema.ts';
import { DiscoveryError, normalizeInputUrl, type DiscoverOptions } from '../feeds/discover.ts';
import { FeedFetchError } from '../feeds/http.ts';
import { fetchThroughPool } from '../feeds/refresh.ts';
import {
	HTML_ACCEPT,
	normalizeRecipe,
	parsePage,
	readWebPage,
	type ReadPage,
	type WebRecipe
} from '../feeds/web-page.ts';
import { resolveSource, webPagePreview, type WebPagePreview } from './follow.ts';

/** The ledger's stage for recipes: Settings → Costs lists them under it. */
export const RECIPE_STAGE = 'web_recipe';
/** Recipe calls per user in 24 hours; a recipe takes one or two. One costs about $0.003. */
export const RECIPE_DAILY_CAP = 30;
/** Models that write the recipe, in order; the next one if a model fails. */
export const RECIPE_MODELS = ['openai/gpt-6-luna', 'anthropic/claude-haiku-5.5'];
/** Characters of simplified HTML the model reads: about 15,000 tokens. */
export const OUTLINE_CHARS = 60_000;
const MAX_PAGE_BYTES = 5 * 1024 * 1024;
const DAY_MS = 86_400_000;

/** A recipe couldn't be made: `too_many` recipes today, or the page `not_html`. */
export class RecipeError extends Error {
	readonly kind: 'too_many' | 'not_html';
	constructor(kind: RecipeError['kind'], message: string) {
		super(message);
		this.name = 'RecipeError';
		this.kind = kind;
	}
}

export interface SuggestedRecipe {
	recipe: WebRecipe;
	/** What the recipe finds on the page now. */
	preview: WebPagePreview;
	/** Set when no list of posts was found and the page is watched for changes instead. */
	note: string | null;
	costUsd: number;
	model: string | null;
}

/** Elements that never hold posts, removed before the model reads the page. */
const NOISE =
	'script, style, noscript, svg, iframe, template, link, meta, canvas, video, audio, source, object, embed, form select, form option';
/** Attributes a selector may use; every other one is dropped. */
const KEPT_ATTRIBUTES = new Set([
	'class',
	'id',
	'href',
	'datetime',
	'src',
	'data-src',
	'itemprop',
	'itemtype',
	'role',
	'rel'
]);

type OutlineElement = {
	tagName: string;
	attributes: ArrayLike<{ name: string; value: string }>;
	removeAttribute(name: string): void;
	setAttribute(name: string, value: string): void;
	remove(): void;
	innerHTML: string;
	querySelectorAll(selector: string): Iterable<OutlineElement>;
	querySelector(selector: string): OutlineElement | null;
};

/**
 * A page's HTML made small for the model: no scripts, styles or images' data, only the
 * attributes selectors use, long texts cut, at most `max` characters. When the page is too
 * long, its main part only.
 */
export function pageOutline(html: string, max = OUTLINE_CHARS): string {
	const document = parsePage(html) as unknown as OutlineElement & { body: OutlineElement | null };
	for (const element of [...document.querySelectorAll(NOISE)]) element.remove();
	for (const element of [...document.querySelectorAll('body *')]) {
		for (const { name, value } of [...Array.from(element.attributes)]) {
			if (!KEPT_ATTRIBUTES.has(name) || value.startsWith('data:')) element.removeAttribute(name);
			else if (value.length > 120) element.setAttribute(name, value.slice(0, 120));
		}
	}
	const squeeze = (markup: string) =>
		markup
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/\s+/g, ' ')
			.replace(/>\s+</g, '><')
			// Long texts: their start is enough to see what they are.
			.replace(/>([^<]{160,})</g, (_, text: string) => `>${text.slice(0, 150)}…<`);
	let outline = squeeze(document.body?.innerHTML ?? '');
	if (outline.length > max) {
		const main = document.querySelector('main, [role="main"], #content, #main, .content');
		if (main) outline = squeeze(main.innerHTML);
	}
	return outline.slice(0, max);
}

const FIELD_SCHEMA = { type: 'string' } as const;

/** The request: the page's outline and, on a second try, what was wrong with the first. */
export function recipeChat(
	pageUrl: string,
	title: string,
	outline: string,
	retry?: { recipe: string; problem: string }
): ChatRequest {
	const system = [
		'You write extraction recipes for a news reader that follows web pages without an RSS feed. A recipe is CSS selectors, applied to the page’s HTML on every fetch without you. Return JSON only.',
		'',
		'- mode "list": the page lists posts, articles, news or releases, each with a link to its own page. "item" selects every post on the page (one element per post). The fields are selectors inside one post.',
		'- mode "page": the page lists no such posts (a single article, a product, a changelog without links). It is watched for changes. "content" selects the part to watch, or is empty for the main text.',
		'- A field ending in @attribute reads that attribute: "a.title@href", "time@datetime", "img@src". Without it, the element’s text. "@href" alone reads the post element’s own attribute.',
		'- url: the link to the post’s own page, usually "a@href" or "h2 a@href". title: the post’s headline. date: prefer "time@datetime". summary: a teaser text, if any. image: the post’s picture. author: if shown. Leave a field empty when the posts don’t have it.',
		'- Use selectors that stay valid when posts change: element names, stable class names, itemprop. Avoid :nth-child, ids of single posts, and generated class names like "css-1x2y3z" or "sc-AbCd".',
		'- "item" must not also match navigation, footers, or "related" boxes. Prefer the posts in the main part of the page.',
		'- reason: one sentence on what the page is and what you chose.'
	].join('\n');
	const user = [
		`Page: ${pageUrl}`,
		`Title: ${title}`,
		'',
		'Simplified HTML (scripts, styles and most attributes removed; long texts cut):',
		outline,
		...(retry
			? [
					'',
					`Your previous recipe: ${retry.recipe}`,
					`It failed on the page: ${retry.problem}`,
					'Write a corrected recipe.'
				]
			: [])
	].join('\n');
	return {
		models: RECIPE_MODELS,
		reasoning: { enabled: false },
		max_tokens: 600,
		response_format: {
			type: 'json_schema',
			json_schema: {
				name: 'web_recipe',
				strict: true,
				schema: {
					type: 'object',
					additionalProperties: false,
					required: [
						'mode',
						'item',
						'title',
						'url',
						'date',
						'summary',
						'image',
						'author',
						'content',
						'reason'
					],
					properties: {
						mode: { type: 'string', enum: ['list', 'page'] },
						item: FIELD_SCHEMA,
						title: FIELD_SCHEMA,
						url: FIELD_SCHEMA,
						date: FIELD_SCHEMA,
						summary: FIELD_SCHEMA,
						image: FIELD_SCHEMA,
						author: FIELD_SCHEMA,
						content: FIELD_SCHEMA,
						reason: FIELD_SCHEMA
					}
				}
			}
		},
		messages: [
			{ role: 'system', content: system },
			{ role: 'user', content: user }
		]
	};
}

/** The model's answer as a recipe. Throws DiscoveryError for one that won't do. */
export function recipeFromChat(model: string, content: string): WebRecipe {
	let answer: Record<string, unknown>;
	try {
		answer = JSON.parse(content) as Record<string, unknown>;
	} catch {
		throw new DiscoveryError(`${model} returned no valid JSON.`);
	}
	const text = (key: string) => (typeof answer[key] === 'string' ? (answer[key] as string) : '');
	return normalizeRecipe({
		mode: text('mode'),
		item: text('item'),
		content: text('content'),
		fields: {
			title: text('title'),
			url: text('url'),
			date: text('date'),
			summary: text('summary'),
			image: text('image'),
			author: text('author')
		}
	});
}

function callsToday(db: Db, userId: string, now: Date): number {
	return (
		db
			.select({ n: sql<number>`count(*)` })
			.from(aiCalls)
			.where(
				and(
					eq(aiCalls.userId, userId),
					eq(aiCalls.stage, RECIPE_STAGE),
					gte(aiCalls.createdAt, new Date(now.getTime() - DAY_MS))
				)
			)
			.get()?.n ?? 0
	);
}

/**
 * Proposes a recipe for a web page: fetches it, asks a model, and checks the recipe on the
 * page; a recipe that finds no posts is asked for once more with the reason. If that fails
 * too, the page is watched for changes instead (`note` says so). Stores nothing but the cost.
 * Paid by the user within their budget (BudgetExceededError otherwise). RecipeError `too_many`
 * after RECIPE_DAILY_CAP calls in 24 hours, `not_html` for an address that isn't a page;
 * FeedFetchError when the page can't be fetched.
 */
export async function suggestRecipe(
	db: Db,
	ai: AiClient,
	userId: string,
	input: string,
	options: DiscoverOptions & { now?: () => Date } = {}
): Promise<SuggestedRecipe> {
	const now = options.now ?? (() => new Date());
	if (callsToday(db, userId, now()) >= RECIPE_DAILY_CAP)
		throw new RecipeError('too_many', 'That’s a lot of recipes in 24 hours. Try again later.');
	const url = normalizeInputUrl(input);
	const document = await fetchThroughPool(url, {
		dispatcher: options.dispatcher,
		pool: options.pool,
		timeoutMs: options.timeoutMs,
		maxBytes: MAX_PAGE_BYTES,
		headers: { accept: HTML_ACCEPT }
	});
	if (document.status !== 'ok') throw new FeedFetchError('http', 'The page sent nothing.');
	if (!/html/i.test(document.contentType))
		throw new RecipeError(
			'not_html',
			'The address isn’t a web page. If it’s a feed, follow it under Feed or site.'
		);

	const pageUrl = document.finalUrl;
	const title = (/<title[^>]*>([^<]*)/i.exec(document.body)?.[1] ?? '').trim();
	const outline = pageOutline(document.body);
	let costUsd = 0;
	let model: string | null = null;
	let recipe: WebRecipe | undefined;
	let page: ReadPage | undefined;
	let retry: { recipe: string; problem: string } | undefined;
	for (let attempt = 0; attempt < 2 && !recipe; attempt++) {
		const chat = await ai.chat(recipeChat(pageUrl, title, outline, retry), {
			userIds: [userId],
			stage: RECIPE_STAGE
		});
		costUsd += chat.usage.costUsd;
		model = chat.model;
		let candidate: WebRecipe;
		try {
			candidate = recipeFromChat(chat.model, chat.content);
		} catch (error) {
			if (!(error instanceof DiscoveryError)) throw error;
			retry = { recipe: chat.content.slice(0, 1000), problem: error.message };
			continue;
		}
		try {
			page = readWebPage(document.body, candidate, { pageUrl, fetchedAt: now() });
			recipe = candidate;
		} catch (error) {
			if (!(error instanceof FeedFetchError)) throw error;
			retry = { recipe: JSON.stringify(candidate), problem: error.message };
		}
	}
	const note = recipe
		? null
		: 'No list of posts found on the page, so Hotaru watches it for changes. Edit the recipe if the page does list posts.';
	recipe ??= { mode: 'page' };
	page ??= readWebPage(document.body, recipe, { pageUrl, fetchedAt: now() });
	const source = resolveSource({ url: pageUrl, recipe });
	return { recipe, preview: webPagePreview(db, userId, source.url, page), note, costUsd, model };
}
