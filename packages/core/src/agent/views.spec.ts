import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { itemKeywords, items, keywords, savedViews, topics, userItems } from '../db/schema.ts';
import { addItems } from '../services/items.ts';
import { createKeyword } from '../services/keywords.ts';
import { getSubscription, subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { runAgentTool, AgentToolError } from './tools.ts';
import {
	deleteSavedView,
	getSavedView,
	listSavedViews,
	MAX_SAVED_VIEWS,
	resolveView,
	saveView,
	SavedViewError,
	updateSavedView,
	validateViewSpec,
	ViewSpecError,
	type ResolvedBlock,
	type ViewSpec
} from './views.ts';

let db: Db;
let alice: string;
let bob: string;
const NOW = new Date('2026-11-15T12:00:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

/** The item IDs by guid. */
let ids: Record<string, string>;

function score(guid: string, signal: number | null, gate: 'passed' | 'filtered' = 'passed') {
	db.update(userItems)
		.set({ signal, facts: 0.5, hype: 0.2, gate })
		.where(and(eq(userItems.userId, alice), eq(userItems.itemId, ids[guid]!)))
		.run();
}

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	const daily = subscribe(db, alice, {
		type: 'rss',
		url: 'https://daily.test/feed',
		title: 'The Daily'
	}).subscription.id;
	const source = getSubscription(db, alice, daily)!.sourceId;
	addItems(db, source, [
		{
			guid: 'ai-1',
			title: 'AI model beats benchmark',
			url: 'https://d.test/1',
			publishedAt: ago(1)
		},
		{ guid: 'ai-2', title: 'AI chips get cheaper', url: 'https://d.test/2', publishedAt: ago(2) },
		{ guid: 'ai-3', title: 'AI hype peaks', url: 'https://d.test/3', publishedAt: ago(3) },
		{ guid: 'ai-old', title: 'AI in the eighties', url: 'https://d.test/4', publishedAt: ago(20) },
		{ guid: 'garden', title: 'Gardening in November', url: 'https://d.test/5', publishedAt: ago(1) }
	]);
	ids = Object.fromEntries(
		db
			.select({ guid: items.guid, id: items.id })
			.from(items)
			.all()
			.map((row) => [row.guid, row.id])
	);
	score('ai-1', 0.6);
	score('ai-2', 0.9);
	score('ai-3', 0.1);
	score('ai-old', 1);
	score('garden', 0.95);
});

const cards = (block: ResolvedBlock) =>
	block.type === 'card_list' || block.type === 'comparison'
		? block.items.map((card) => card.title)
		: [];

/** “Show me this week's top Signal items about AI”, as the instructions spell it. */
const topSignalAboutAi: ViewSpec = {
	title: 'This week’s top Signal items about AI',
	blocks: [{ type: 'card_list', about: 'AI', since_days: 7, sort: 'signal' }]
};

describe('validateViewSpec', () => {
	it('accepts every kind of block', () => {
		const result = validateViewSpec({
			title: 'Everything',
			blocks: [
				{ type: 'card_list', item_ids: ['a', 'b'] },
				{ type: 'story', item_id: 'a' },
				{ type: 'comparison', item_ids: ['a', 'b'] },
				{ type: 'table', columns: ['Source', 'Items'], rows: [['Daily', 4]] },
				{
					type: 'chart',
					kind: 'bar',
					labels: ['Mon', 'Tue'],
					series: [{ name: 'Items', values: [3, 5] }],
					unit: 'items'
				},
				{ type: 'keyword_cloud', limit: 10 }
			]
		});
		expect(result).toMatchObject({ ok: true });
	});

	it('names every problem, with where it is', () => {
		const result = validateViewSpec({
			title: 'Broken',
			blocks: [
				{ type: 'carousel' },
				{ type: 'card_list', limit: 500, html: '<script>' },
				{ type: 'table', columns: ['A', 'B'], rows: [['only one']] },
				{ type: 'chart', kind: 'pie', labels: ['x'], series: [{ name: 's', values: [1] }] }
			]
		});
		expect(result.ok).toBe(false);
		const problems = result.ok ? [] : result.problems.join('\n');
		expect(problems).toContain('/blocks/0/type');
		expect(problems).toContain('/blocks/1/limit');
		expect(problems).toContain('/blocks/1/html');
		expect(problems).toContain('/blocks/3/kind');
	});

	it('checks what the schema can’t: rows, values, and one way to pick items', () => {
		const result = validateViewSpec({
			title: 'Shapes',
			blocks: [
				{ type: 'table', columns: ['A', 'B'], rows: [['one']] },
				{ type: 'chart', kind: 'line', labels: ['a', 'b'], series: [{ name: 's', values: [1] }] },
				{ type: 'card_list', item_ids: ['x'], sort: 'signal' }
			]
		});
		expect(result).toEqual({
			ok: false,
			problems: [
				'/blocks/0/rows/0: 1 cells, expected 2 (one per column)',
				'/blocks/1/series/0/values: 1 values, expected 2 (one per label)',
				'/blocks/2: item_ids or sort, not both'
			]
		});
	});

	it('refuses anything that isn’t a view', () => {
		for (const value of [null, 'html', [], { title: 'No blocks', blocks: [] }, { blocks: [{}] }])
			expect(validateViewSpec(value).ok).toBe(false);
		const tooMany = { title: 'x', blocks: Array(7).fill({ type: 'keyword_cloud' }) };
		expect(validateViewSpec(tooMany).ok).toBe(false);
	});
});

describe('resolveView', () => {
	it('“this week’s top Signal items about AI”: a full-text search, best Signal first', () => {
		const view = resolveView(db, alice, topSignalAboutAi, NOW);
		const [list] = view.blocks;
		// The old one is older than a week, the garden isn't about AI.
		expect(cards(list!)).toEqual([
			'AI chips get cheaper',
			'AI model beats benchmark',
			'AI hype peaks'
		]);
		expect(list).toMatchObject({ matched: { search: 'AI' }, error: null });
	});

	it('uses the keyword with that name when there is one', () => {
		const keyword = createKeyword(db, alice, { name: 'ai', weight: 50 });
		for (const guid of ['ai-1', 'ai-old'])
			db.insert(itemKeywords)
				.values({ userId: alice, itemId: ids[guid]!, keywordId: keyword.id })
				.run();
		const [list] = resolveView(db, alice, topSignalAboutAi, NOW).blocks;
		expect(cards(list!)).toEqual(['AI model beats benchmark']);
		expect(list).toMatchObject({ matched: { keyword: 'ai' } });
	});

	it('leaves out what the gate filtered, and applies score bounds and the limit', () => {
		score('ai-2', 0.9, 'filtered');
		const [list] = resolveView(
			db,
			alice,
			{ title: 't', blocks: [{ type: 'card_list', about: 'AI', min_signal: 50, limit: 5 }] },
			NOW
		).blocks;
		expect(cards(list!).sort()).toEqual(['AI in the eighties', 'AI model beats benchmark']);

		const [stream] = resolveView(
			db,
			alice,
			{ title: 't', blocks: [{ type: 'card_list', since_days: 7, sort: 'signal', limit: 2 }] },
			NOW
		).blocks;
		expect(cards(stream!)).toEqual(['Gardening in November', 'AI model beats benchmark']);
	});

	it('keeps to a tag and a topic, by name, also in a full-text search', () => {
		const weekly = subscribe(db, alice, {
			type: 'rss',
			url: 'https://weekly.test/feed',
			title: 'The Weekly',
			tags: ['Tech']
		}).subscription.id;
		addItems(db, getSubscription(db, alice, weekly)!.sourceId, [
			{ guid: 'w-ai', title: 'AI weekly roundup', url: 'https://w.test/1', publishedAt: ago(1) }
		]);
		const wAi = db.select({ id: items.id }).from(items).where(eq(items.guid, 'w-ai')).get()!.id;
		const list = (block: Record<string, unknown>) =>
			resolveView(
				db,
				alice,
				{ title: 't', blocks: [{ type: 'card_list', ...block }] } as ViewSpec,
				NOW
			).blocks[0]!;
		expect(cards(list({ tag: 'tech' }))).toEqual(['AI weekly roundup']);
		expect(cards(list({ tag: 'Tech', about: 'AI' }))).toEqual(['AI weekly roundup']);
		expect(list({ tag: 'Nope' })).toMatchObject({
			items: [],
			error: 'You have no tag named “Nope”.'
		});

		const topic = db.insert(topics).values({ userId: alice, name: 'Hardware' }).returning().get();
		const chips = createKeyword(db, alice, { name: 'chips', weight: 0 });
		db.update(keywords).set({ topicId: topic.id }).where(eq(keywords.id, chips.id)).run();
		for (const itemId of [ids['ai-2']!, wAi])
			db.insert(itemKeywords).values({ userId: alice, itemId, keywordId: chips.id }).run();
		expect(cards(list({ topic: 'hardware', sort: 'newest' }))).toEqual([
			'AI weekly roundup',
			'AI chips get cheaper'
		]);
		expect(cards(list({ topic: 'Hardware', tag: 'Tech' }))).toEqual(['AI weekly roundup']);
		expect(cards(list({ topic: 'Hardware', about: 'cheaper' }))).toEqual(['AI chips get cheaper']);
		expect(list({ topic: 'Nope' }).error).toBe('You have no topic named “Nope”.');
	});

	it('finds items by ID only in the reader’s own stream', () => {
		const spec: ViewSpec = {
			title: 't',
			blocks: [{ type: 'comparison', item_ids: [ids['ai-1']!, ids['ai-2']!] }]
		};
		expect(cards(resolveView(db, alice, spec, NOW).blocks[0]!)).toHaveLength(2);
		// Bob follows nothing: the same IDs show nothing of Alice's.
		const [theirs] = resolveView(db, bob, spec, NOW).blocks;
		expect(theirs).toMatchObject({ items: [], error: '2 of these items aren’t in your stream.' });
	});

	it('takes titles and summaries from the stream, tables and charts from the spec', () => {
		const view = resolveView(
			db,
			alice,
			{
				title: 't',
				blocks: [
					{ type: 'story', item_id: ids['ai-1']! },
					{ type: 'table', columns: ['A'], rows: [['<b>x</b>']] },
					{ type: 'keyword_cloud' }
				]
			},
			NOW
		);
		expect(view.blocks[0]).toMatchObject({
			type: 'story',
			lead: { title: 'AI model beats benchmark', sourceTitle: 'The Daily', image: false },
			coverage: []
		});
		expect(view.blocks[1]).toMatchObject({ rows: [['<b>x</b>']] });
		expect(view.blocks[2]).toMatchObject({ keywords: [], error: 'No keywords on your items yet.' });
	});
});

describe('the show_view tool', () => {
	it('checks the spec and tells the agent what it shows, in counts', () => {
		const result = runAgentTool(db, alice, 'show_view', topSignalAboutAi, 'call-1', NOW);
		expect(result.view).toEqual(topSignalAboutAi);
		expect(result.text).toBe(
			'Showing “This week’s top Signal items about AI” next to the chat: a card list of 3 items from a full-text search (no keyword has that name).'
		);
		// No feed text goes back to the model.
		expect(result.text).not.toContain('chips');
	});

	it('fails an invalid spec with every problem, and shows nothing', () => {
		expect(() =>
			runAgentTool(
				db,
				alice,
				'show_view',
				{ title: 'x', blocks: [{ type: 'iframe', src: 'https://evil.test' }] },
				'call-2',
				NOW
			)
		).toThrow(AgentToolError);
		expect(() =>
			runAgentTool(db, alice, 'show_view', { title: 'x', blocks: [] }, 'call-3', NOW)
		).toThrow(/The view isn’t valid, nothing was shown.*\/blocks/);
	});
});

describe('saved views', () => {
	it('pins, lists, renames and removes a view, for its reader only', () => {
		const saved = saveView(db, alice, { spec: topSignalAboutAi });
		expect(saved).toMatchObject({ title: topSignalAboutAi.title, spec: topSignalAboutAi });
		// Pinning the same spec again is the same view.
		expect(saveView(db, alice, { spec: topSignalAboutAi, title: 'Again' }).id).toBe(saved.id);
		expect(listSavedViews(db, alice)).toHaveLength(1);

		expect(listSavedViews(db, bob)).toEqual([]);
		expect(getSavedView(db, bob, saved.id)).toBeNull();
		expect(() => updateSavedView(db, bob, saved.id, { title: 'Mine' })).toThrow(SavedViewError);
		expect(() => deleteSavedView(db, bob, saved.id)).toThrow(SavedViewError);

		expect(updateSavedView(db, alice, saved.id, { title: '  AI this week ' }).title).toBe(
			'AI this week'
		);
		deleteSavedView(db, alice, saved.id);
		expect(getSavedView(db, alice, saved.id)).toBeNull();
	});

	it('changes a pinned view’s spec by hand, and refuses an invalid one', () => {
		const saved = saveView(db, alice, { spec: topSignalAboutAi });
		const spec: ViewSpec = {
			title: 'AI, two weeks',
			blocks: [{ type: 'card_list', about: 'AI', since_days: 14, sort: 'newest', limit: 5 }]
		};
		const changed = updateSavedView(db, alice, saved.id, { title: 'AI, two weeks', spec });
		expect(changed).toMatchObject({ id: saved.id, title: 'AI, two weeks', spec });
		expect(getSavedView(db, alice, saved.id)!.spec).toEqual(spec);
		expect(() =>
			updateSavedView(db, alice, saved.id, { spec: { title: 'x', blocks: [] } })
		).toThrow(ViewSpecError);
		expect(() => updateSavedView(db, alice, saved.id, { title: '  ' })).toThrow(ViewSpecError);
		expect(getSavedView(db, alice, saved.id)!.spec).toEqual(spec);
	});

	it('refuses an invalid spec, and more than the limit', () => {
		expect(() => saveView(db, alice, { spec: { title: 'x', blocks: [{ type: 'html' }] } })).toThrow(
			ViewSpecError
		);
		for (let i = 0; i < MAX_SAVED_VIEWS; i++)
			saveView(db, alice, { spec: { title: `View ${i}`, blocks: [{ type: 'keyword_cloud' }] } });
		expect(() =>
			saveView(db, alice, { spec: { title: 'One more', blocks: [{ type: 'keyword_cloud' }] } })
		).toThrow(/at most 50 views/);
	});

	it('marks a stored spec that no longer passes the check, instead of showing it', () => {
		const saved = saveView(db, alice, { spec: topSignalAboutAi });
		db.update(savedViews)
			.set({ spec: { title: 'Old', blocks: [{ type: 'carousel' }] } })
			.where(eq(savedViews.id, saved.id))
			.run();
		const stale = getSavedView(db, alice, saved.id)!;
		expect(stale.spec).toBeNull();
		expect(stale.problems.join()).toContain('/blocks/0/type');
	});
});
