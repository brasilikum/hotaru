import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { integrations, itemSaves, items, userItems } from '../db/schema.ts';
import {
	createActionRule,
	deleteActionRule,
	describeActions,
	getActionRule,
	listActionRules,
	previewActionRule,
	updateActionRule
} from './action-rules.ts';
import { createFilterRule, FilterError } from './filters.ts';
import { addItems, type NewItem } from './items.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let bob: string;
let news: string;
const NOW = new Date();

let n = 0;
const item = (title: string, extra: Partial<NewItem> = {}): NewItem => ({
	guid: `g${++n}`,
	title,
	url: `https://news.test/${n}`,
	publishedAt: new Date(NOW.getTime() - n * 60_000),
	...extra
});

const state = (title: string, userId = alice) =>
	db
		.select({ readAt: userItems.readAt, starredAt: userItems.starredAt })
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.where(and(eq(userItems.userId, userId), eq(items.title, title)))
		.get()!;
const save = (title: string, userId = alice) =>
	db
		.select({
			status: itemSaves.status,
			collectionId: itemSaves.collectionId,
			tags: itemSaves.tags,
			attempts: itemSaves.attempts
		})
		.from(itemSaves)
		.innerJoin(items, eq(items.id, itemSaves.itemId))
		.where(and(eq(itemSaves.userId, userId), eq(items.title, title)))
		.get();
const connectRaindrop = (userId = alice) =>
	db.insert(integrations).values({ userId, kind: 'raindrop', credentials: 'v1.x.y.z' }).run();

const svelte = [{ type: 'text', field: 'title', value: 'svelte' }] as const;

beforeEach(() => {
	({ db } = testDb());
	n = 0;
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	news = subscribe(db, alice, { type: 'rss', url: 'https://news.test/feed', title: 'The Daily' })
		.source.id;
	subscribe(db, bob, { type: 'rss', url: 'https://news.test/feed' });
	addItems(db, news, [item('Svelte 6 is out'), item('Rust news')]);
});

describe('creating a rule', () => {
	it('is named after its actions and conditions', () => {
		const rule = createActionRule(db, alice, {
			conditions: [...svelte],
			actions: [{ type: 'star' }, { type: 'read' }]
		});
		expect(rule).toMatchObject({
			name: 'Mark as read and star: “svelte” in the title',
			actions: [{ type: 'read' }, { type: 'star' }],
			actionsDescription: 'mark as read and star',
			status: 'active',
			appliedCount: 0,
			warnings: []
		});
		expect(listActionRules(db, alice)).toHaveLength(1);
		expect(listActionRules(db, bob)).toHaveLength(0);
	});

	it('changes nothing on the items already there', () => {
		createActionRule(db, alice, { conditions: [...svelte], actions: [{ type: 'read' }] });
		expect(state('Svelte 6 is out').readAt).toBeNull();
	});

	it('needs an action, each once, and valid conditions', () => {
		const bad =
			(actions: never[], conditions: never[] = [...svelte] as never[]) =>
			() =>
				createActionRule(db, alice, { conditions, actions });
		expect(bad([])).toThrow(FilterError);
		expect(bad([{ type: 'read' }, { type: 'read' }] as never[])).toThrow('only once');
		expect(bad([{ type: 'archive' }] as never[])).toThrow('Unknown action');
		expect(bad([{ type: 'read' }] as never[], [])).toThrow('at least one condition');
	});

	it('saves to Raindrop only once Raindrop is connected', () => {
		const input = { conditions: [...svelte], actions: [{ type: 'raindrop' as const }] };
		expect(() => createActionRule(db, alice, input)).toThrow('Connect Raindrop');
		connectRaindrop();
		const rule = createActionRule(db, alice, {
			...input,
			actions: [{ type: 'raindrop', collectionId: 12, tags: [' svelte ', 'Svelte', 'web'] }]
		});
		expect(rule.actions).toEqual([{ type: 'raindrop', collectionId: 12, tags: ['svelte', 'web'] }]);
		expect(rule.actionsDescription).toBe('save to Raindrop');
	});
});

describe('new items', () => {
	it('are marked read and starred', () => {
		createActionRule(db, alice, {
			conditions: [...svelte],
			actions: [{ type: 'read' }, { type: 'star' }]
		});
		addItems(db, news, [item('Svelte runes explained'), item('Go news')]);
		expect(state('Svelte runes explained').readAt).not.toBeNull();
		expect(state('Svelte runes explained').starredAt).not.toBeNull();
		expect(state('Go news')).toEqual({ readAt: null, starredAt: null });
		const [rule] = listActionRules(db, alice);
		expect(rule).toMatchObject({ appliedCount: 1 });
		expect(rule!.lastAppliedAt).not.toBeNull();
	});

	it('are run on per user', () => {
		createActionRule(db, alice, { conditions: [...svelte], actions: [{ type: 'star' }] });
		createActionRule(db, bob, {
			conditions: [{ type: 'text', field: 'any', value: 'rust' }],
			actions: [{ type: 'read' }]
		});
		addItems(db, news, [item('Svelte and Rust')]);
		expect(state('Svelte and Rust', alice)).toMatchObject({ readAt: null });
		expect(state('Svelte and Rust', alice).starredAt).not.toBeNull();
		expect(state('Svelte and Rust', bob)).toMatchObject({ starredAt: null });
		expect(state('Svelte and Rust', bob).readAt).not.toBeNull();
	});

	it('run every rule that matches', () => {
		createActionRule(db, alice, { conditions: [...svelte], actions: [{ type: 'read' }] });
		createActionRule(db, alice, {
			conditions: [{ type: 'source', sourceId: news }],
			actions: [{ type: 'star' }]
		});
		addItems(db, news, [item('Svelte tips')]);
		expect(state('Svelte tips').readAt).not.toBeNull();
		expect(state('Svelte tips').starredAt).not.toBeNull();
	});

	it('run no rule when a filter rule mutes them', () => {
		createFilterRule(db, alice, {
			conditions: [{ type: 'text', field: 'any', value: 'sponsored' }]
		});
		createActionRule(db, alice, { conditions: [...svelte], actions: [{ type: 'star' }] });
		addItems(db, news, [item('Sponsored: Svelte course')]);
		expect(state('Sponsored: Svelte course').starredAt).toBeNull();
		expect(listActionRules(db, alice)[0]!.appliedCount).toBe(0);
	});

	it('run no paused rule', () => {
		const rule = createActionRule(db, alice, {
			conditions: [...svelte],
			actions: [{ type: 'read' }]
		});
		updateActionRule(db, alice, rule.id, { enabled: false });
		addItems(db, news, [item('Svelte again')]);
		expect(state('Svelte again').readAt).toBeNull();
	});

	it('are queued for Raindrop, with the rule’s collection and tags', () => {
		connectRaindrop();
		createActionRule(db, alice, {
			conditions: [...svelte],
			actions: [{ type: 'raindrop', collectionId: 12, tags: ['svelte'] }]
		});
		addItems(db, news, [item('Svelte save me'), item('Svelte without link', { url: null })]);
		expect(save('Svelte save me')).toEqual({
			status: 'saving',
			collectionId: 12,
			tags: ['svelte'],
			attempts: 0
		});
		expect(save('Svelte without link')).toBeUndefined();
		// Bob has no rule.
		expect(save('Svelte save me', bob)).toBeUndefined();
	});

	it('are not queued for Raindrop once it is disconnected', () => {
		connectRaindrop();
		const rule = createActionRule(db, alice, {
			conditions: [...svelte],
			actions: [{ type: 'raindrop' }]
		});
		db.delete(integrations).run();
		expect(getActionRule(db, alice, rule.id).warnings).toEqual(['raindrop_not_connected']);
		addItems(db, news, [item('Svelte unsaved')]);
		expect(save('Svelte unsaved')).toBeUndefined();
		// Turning it on again needs a connection.
		updateActionRule(db, alice, rule.id, { enabled: false });
		expect(() => updateActionRule(db, alice, rule.id, { enabled: true })).toThrow(
			'Connect Raindrop'
		);
	});
});

describe('changing rules', () => {
	it('renames a rule named after its conditions, keeps a given name', () => {
		const auto = createActionRule(db, alice, {
			conditions: [...svelte],
			actions: [{ type: 'read' }]
		});
		expect(updateActionRule(db, alice, auto.id, { actions: [{ type: 'star' }] }).name).toBe(
			'Star: “svelte” in the title'
		);
		const named = createActionRule(db, alice, {
			name: 'Svelte stars',
			conditions: [...svelte],
			actions: [{ type: 'star' }]
		});
		expect(updateActionRule(db, alice, named.id, { actions: [{ type: 'read' }] }).name).toBe(
			'Svelte stars'
		);
	});

	it('deletes a rule; items keep what it did', () => {
		const rule = createActionRule(db, alice, {
			conditions: [...svelte],
			actions: [{ type: 'star' }]
		});
		addItems(db, news, [item('Svelte kept')]);
		deleteActionRule(db, alice, rule.id);
		expect(listActionRules(db, alice)).toEqual([]);
		expect(state('Svelte kept').starredAt).not.toBeNull();
		expect(() => deleteActionRule(db, alice, rule.id)).toThrow('No such rule');
	});

	it('never touches another user’s rule', () => {
		const rule = createActionRule(db, alice, {
			conditions: [...svelte],
			actions: [{ type: 'star' }]
		});
		expect(() => updateActionRule(db, bob, rule.id, { enabled: false })).toThrow('No such rule');
		expect(() => deleteActionRule(db, bob, rule.id)).toThrow('No such rule');
	});
});

describe('preview', () => {
	it('counts the items the conditions match now', () => {
		const preview = previewActionRule(db, alice, [...svelte]);
		expect(preview.count).toBe(1);
		expect(preview.items[0]).toMatchObject({ title: 'Svelte 6 is out', sourceTitle: 'The Daily' });
	});
});

describe('describeActions', () => {
	it('joins the actions in words', () => {
		expect(describeActions([{ type: 'read' }])).toBe('mark as read');
		expect(describeActions([{ type: 'read' }, { type: 'star' }, { type: 'raindrop' }])).toBe(
			'mark as read, star and save to Raindrop'
		);
	});
});
