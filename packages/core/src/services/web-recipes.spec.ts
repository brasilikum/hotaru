import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recordAiCall } from '../ai/ledger.ts';
import type { AiClient, ChatRequest } from '../ai/openrouter.ts';
import type { Db } from '../db/client.ts';
import { sources } from '../db/schema.ts';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { HostPool } from '../feeds/pool.ts';
import { testServer } from '../feeds/test-server.ts';
import { webSourceUrl } from '../feeds/web-page.ts';
import { createUser, testDb } from './test-db.ts';
import { NoModelKeyError } from './model-keys.ts';
import { recordingOpenRouter, storeModelKey } from './test-openrouter.ts';
import {
	pageOutline,
	RECIPE_DAILY_CAP,
	RECIPE_STAGE,
	recipeFromChat,
	RecipeError,
	suggestRecipe
} from './web-recipes.ts';

const page = `<!doctype html><html><head><title>Studio Notes</title><style>.x{}</style>
<script>var tracking = 1;</script></head><body>
<nav class="menu" data-track="nav"><a href="/">Home</a></nav>
<!-- a comment -->
<section class="notes">
	<div class="note" onclick="go()" style="color:red"><h3><a href="/notes/b">Note B</a></h3><time datetime="2026-11-19">19.11.</time></div>
	<div class="note"><h3><a href="/notes/a">Note A</a></h3><p>${'Long text. '.repeat(40)}</p><img src="data:image/png;base64,AAAA"></div>
</section>
</body></html>`;

describe('pageOutline', () => {
	it('keeps the structure and the attributes selectors use, nothing else', () => {
		const outline = pageOutline(page);
		expect(outline).toContain('<div class="note"><h3><a href="/notes/b">Note B</a></h3>');
		expect(outline).toContain('<time datetime="2026-11-19">');
		for (const gone of ['tracking', 'onclick', 'style=', 'data-track', 'a comment', 'data:image'])
			expect(outline).not.toContain(gone);
		// Long texts are cut.
		expect(outline).toMatch(/Long text\. [^<]{0,150}…</);
	});

	it('reads only the main part of a page that is too long', () => {
		const long = `<html><body><div>${'<p>filler</p>'.repeat(500)}</div><main><ul><li>post</li></ul></main></body></html>`;
		expect(pageOutline(long, 200)).toBe('<ul><li>post</li></ul>');
	});
});

describe('recipeFromChat', () => {
	it('turns the model’s answer into a recipe, empty fields left out', () => {
		expect(
			recipeFromChat(
				'm',
				JSON.stringify({
					mode: 'list',
					item: '.note',
					title: 'h3',
					url: 'h3 a@href',
					date: 'time@datetime',
					summary: '',
					image: '',
					author: '',
					content: '',
					reason: 'A list of notes.'
				})
			)
		).toEqual({
			mode: 'list',
			item: '.note',
			fields: { title: 'h3', url: 'h3 a@href', date: 'time@datetime' }
		});
		expect(() => recipeFromChat('m', 'not json')).toThrow(/no valid JSON/);
	});
});

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
	server = await testServer({
		'/notes/': (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(page),
		'/data.json': (_req, res) =>
			res.writeHead(200, { 'content-type': 'application/json' }).end('[]')
	});
});
afterAll(() => server.close());

const options = () => ({
	dispatcher: unrestrictedDispatcher(),
	pool: new HostPool({ hostSpacingMs: 0 }),
	timeoutMs: 2_000
});

const answer = (recipe: Record<string, string>) =>
	JSON.stringify({
		mode: 'list',
		item: '',
		title: '',
		url: '',
		date: '',
		summary: '',
		image: '',
		author: '',
		content: '',
		reason: '',
		...recipe
	});

/** A model that gives these answers in turn, and remembers what it was asked. */
function fakeAi(answers: string[]) {
	const requests: ChatRequest[] = [];
	const ai: AiClient = {
		chat: async (request) => {
			requests.push(request);
			return {
				id: `call-${requests.length}`,
				model: 'test/model',
				content: answers[requests.length - 1] ?? answers.at(-1)!,
				usage: { tokensIn: 1000, tokensOut: 50, costUsd: 0.002 }
			};
		},
		decide: () => Promise.reject(new Error('not used'))
	};
	return { ai, requests };
}

let db: Db;
let alice: string;
beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
});

describe('suggestRecipe', () => {
	it('proposes a recipe that finds the posts, with a preview', async () => {
		const { ai, requests } = fakeAi([answer({ item: '.note', date: 'time@datetime' })]);
		const result = await suggestRecipe(db, ai, alice, server.url('/notes/'), options());
		expect(result).toMatchObject({
			recipe: { mode: 'list', item: '.note', fields: { date: 'time@datetime' } },
			note: null,
			costUsd: 0.002,
			model: 'test/model',
			preview: {
				url: webSourceUrl(server.url('/notes/'), result.recipe),
				title: 'Studio Notes',
				itemCount: 2
			}
		});
		expect(requests).toHaveLength(1);
		const user = requests[0]!.messages[1]!.content;
		expect(user).toContain('Title: Studio Notes');
		expect(user).toContain('<div class="note">');
		// Nothing is kept.
		expect(db.select().from(sources).all()).toEqual([]);
	});

	it('asks again with the reason when the recipe finds nothing', async () => {
		const { ai, requests } = fakeAi([answer({ item: '.post' }), answer({ item: 'div.note' })]);
		const result = await suggestRecipe(db, ai, alice, server.url('/notes/'), options());
		expect(result.recipe).toMatchObject({ item: 'div.note' });
		expect(result.costUsd).toBeCloseTo(0.004);
		expect(requests[1]!.messages[1]!.content).toMatch(
			/It failed on the page: .*no posts at \.post/
		);
	});

	it('asks again for invalid CSS, then watches the page when nothing works', async () => {
		const { ai, requests } = fakeAi([answer({ item: 'div[[' }), answer({ item: '.post' })]);
		const result = await suggestRecipe(db, ai, alice, server.url('/notes/'), options());
		expect(requests).toHaveLength(2);
		expect(requests[1]!.messages[1]!.content).toContain('isn’t valid CSS');
		expect(result.recipe).toEqual({ mode: 'page' });
		expect(result.note).toMatch(/watches it for changes/);
		expect(result.preview.text).toContain('Long text.');
	});

	it('refuses an address that isn’t a page, and too many recipes a day', async () => {
		const { ai, requests } = fakeAi([answer({ item: '.note' })]);
		await expect(suggestRecipe(db, ai, alice, server.url('/data.json'), options())).rejects.toThrow(
			RecipeError
		);
		for (let i = 0; i < RECIPE_DAILY_CAP; i++)
			recordAiCall(db, {
				callId: `c${i}`,
				userIds: [alice],
				stage: RECIPE_STAGE,
				kind: 'model',
				model: 'test/model',
				tokensIn: 1,
				tokensOut: 1,
				costUsd: 0,
				at: new Date()
			});
		await expect(
			suggestRecipe(db, ai, alice, server.url('/notes/'), options())
		).rejects.toMatchObject({ kind: 'too_many' });
		expect(requests).toHaveLength(0);
	});
});

describe('a recipe without the right to use AI (SI-578)', () => {
	it('calls nothing for a reader without a key, and goes out on their own key once set', async () => {
		const { ai, keys } = recordingOpenRouter(db, { content: answer({ item: '.note' }) });
		await expect(
			suggestRecipe(db, ai, alice, server.url('/notes/'), options())
		).rejects.toBeInstanceOf(NoModelKeyError);
		expect(keys).toEqual([]);
		storeModelKey(db, alice, 'sk-or-v1-alice-own-key-0000000000000abcd');
		const result = await suggestRecipe(db, ai, alice, server.url('/notes/'), options());
		expect(result.recipe).toMatchObject({ item: '.note' });
		expect(keys).toEqual(['sk-or-v1-alice-own-key-0000000000000abcd']);
	});
});
