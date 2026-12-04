// Data isolation for the agent's tools (SI-563): the agent acts for one reader, and no tool
// shows or changes another reader's data, whatever IDs or names the model passes. A new tool
// without a case here fails the suite. The API's half: apps/web/src/lib/server/isolation.spec.ts.
import type Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { createFilterRule } from '../services/filters.ts';
import { addItems } from '../services/items.ts';
import { createKeyword } from '../services/keywords.ts';
import { subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import {
	AGENT_TOOLS,
	AgentActionError,
	cancelAgentAction,
	confirmAgentAction,
	runAgentTool,
	undoAgentAction
} from './tools.ts';

const CANARY = 'alice-canary-51c2';
const NOW = new Date('2026-11-23T12:00:00Z');

let db: Db;
let sqlite: Database.Database;
let alice: string;
let bob: string;
let mine: {
	itemId: string;
	sourceId: string;
	subscriptionId: string;
	filterId: string;
	actionId: string;
};

beforeEach(() => {
	({ db, sqlite } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	const { source, subscription } = subscribe(db, alice, {
		type: 'rss',
		url: `https://alice.test/${CANARY}.xml`,
		title: `Feed ${CANARY}`
	});
	addItems(db, source.id, [
		{ guid: 'a', title: `Item ${CANARY}`, url: 'https://alice.test/a', publishedAt: NOW }
	]);
	const itemId = (
		sqlite.prepare('select id from items where source_id = ?').get(source.id) as { id: string }
	).id;
	createKeyword(db, alice, { name: `keyword-${CANARY}`, weight: 30 });
	const filter = createFilterRule(
		db,
		alice,
		{ name: `Filter ${CANARY}`, conditions: [{ type: 'text', field: 'title', value: 'x' }] },
		NOW
	);
	const pending = runAgentTool(
		db,
		alice,
		'delete_keyword',
		{ name: `keyword-${CANARY}` },
		'c',
		NOW
	);
	mine = {
		itemId,
		sourceId: source.id,
		subscriptionId: subscription.id,
		filterId: filter.id,
		actionId: pending.action!.id
	};
	subscribe(db, bob, { type: 'rss', url: 'https://bob.test/feed.xml', title: 'Bob’s feed' });
});

/** Alice's rows in every table with a user_id. */
function aliceRows() {
	const tables = sqlite
		.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
		.all() as { name: string }[];
	const rows: Record<string, string[]> = {};
	for (const { name } of tables) {
		const columns = sqlite.prepare(`pragma table_info("${name}")`).all() as { name: string }[];
		if (!columns.some((c) => c.name === 'user_id')) continue;
		rows[name] = sqlite
			.prepare(`select * from "${name}" where user_id = ?`)
			.all(alice)
			.map((row) => JSON.stringify(row))
			.sort();
	}
	return JSON.stringify(rows);
}

/** The output without the text Bob passed in himself: echoing his own words back leaks nothing. */
function withoutArgs(output: string, args: Record<string, unknown>) {
	const words = JSON.stringify(args).match(/[^"{}[\],:]+/g) ?? [];
	return words
		.filter((word) => word.includes(CANARY))
		.sort((a, b) => b.length - a.length)
		.reduce((text, word) => text.replaceAll(word, '<own words>'), output);
}

/** Arguments that point at Alice's things, by ID and by name. */
const CASES: Record<string, () => Record<string, unknown>[]> = {
	search_items: () => [{ query: CANARY }],
	get_item: () => [{ item_id: mine.itemId }],
	get_story: () => [{ item_id: mine.itemId }],
	list_keywords: () => [{}, { query: CANARY }],
	create_keyword: () => [{ name: `keyword-${CANARY}`, weight: 90 }],
	update_keyword: () => [
		{ name: `keyword-${CANARY}`, weight: -100 },
		{ name: `keyword-${CANARY}`, change: 10, create_if_missing: true }
	],
	pause_keyword: () => [{ name: `keyword-${CANARY}`, paused: true }],
	delete_keyword: () => [{ name: `keyword-${CANARY}` }],
	list_sources: () => [{}, { query: CANARY }],
	update_source: () => [
		{ source: mine.subscriptionId, weight: 2 },
		{ source: mine.sourceId, weight: 2 },
		{ source: CANARY, weight: 2 }
	],
	pause_source: () => [
		{ source: mine.subscriptionId, paused: true },
		{ source: CANARY, paused: true }
	],
	add_filter: () => [{ words: CANARY }],
	list_filters: () => [{}],
	remove_filter: () => [{ filter: mine.filterId }, { filter: `Filter ${CANARY}` }],
	get_stats: () => [{}],
	get_costs: () => [{}],
	show_view: () => [
		{ title: 'Mine', blocks: [{ type: 'card_list', item_ids: [mine.itemId] }] },
		{ title: 'Mine', blocks: [{ type: 'story', item_id: mine.itemId }] }
	]
};

describe('agent tools between readers', () => {
	it('has a case for every tool', () => {
		expect(Object.keys(CASES).sort()).toEqual(AGENT_TOOLS.map((t) => t.name).sort());
	});

	it.each(AGENT_TOOLS.map((tool) => [tool.name] as const))(
		'%s shows and changes nothing of another reader',
		(name) => {
			for (const args of CASES[name]!()) {
				const before = aliceRows();
				let output: string;
				try {
					const result = runAgentTool(db, bob, name, args, crypto.randomUUID(), NOW);
					output = JSON.stringify(result);
					// A change that asks first: Bob confirming it changes only his own things.
					if (result.action?.status === 'pending') {
						output += JSON.stringify(confirmAgentAction(db, bob, result.action.id, NOW));
					}
				} catch (error) {
					output = String(error);
				}
				expect(withoutArgs(output, args), JSON.stringify(args)).not.toContain(CANARY);
				expect(aliceRows(), JSON.stringify(args)).toBe(before);
			}
		}
	);

	it('lets only the reader confirm, cancel or undo their agent’s changes', () => {
		const before = aliceRows();
		for (const decide of [confirmAgentAction, cancelAgentAction, undoAgentAction]) {
			expect(() => decide(db, bob, mine.actionId, NOW)).toThrow(AgentActionError);
		}
		expect(aliceRows()).toBe(before);
	});
});
