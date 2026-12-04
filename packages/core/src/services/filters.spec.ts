import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { itemPipeline, items, userItems, type FilterCondition } from '../db/schema.ts';
import { enqueueArrivals } from '../pipeline/store.ts';
import { matchesPhrase } from './filter-match.ts';
import {
	createFilterRule,
	deleteFilterRule,
	expireFilterRules,
	FilterError,
	listFilterRules,
	previewFilterRule,
	updateFilterRule
} from './filters.ts';
import { addItems, stream, unreadCount, type NewItem } from './items.ts';
import { searchItems } from './search.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let bob: string;
let news: string;
let videos: string;
const NOW = new Date();
const DAY = 86_400_000;

let n = 0;
const item = (title: string, extra: Partial<NewItem> = {}): NewItem => ({
	guid: `g${++n}`,
	title,
	publishedAt: new Date(NOW.getTime() - n * 60_000),
	...extra
});

const titles = (userId = alice) => stream(db, userId).map((entry) => entry.title);
const mutedBy = (title: string, userId = alice) =>
	db
		.select({ mutedBy: userItems.mutedBy })
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.where(and(eq(userItems.userId, userId), eq(items.title, title)))
		.get()?.mutedBy;
const idOf = (title: string) =>
	db.select({ id: items.id }).from(items).where(eq(items.title, title)).get()!.id;

beforeEach(() => {
	({ db } = testDb());
	n = 0;
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	news = subscribe(db, alice, { type: 'rss', url: 'https://news.test/feed', title: 'The Daily' })
		.source.id;
	subscribe(db, bob, { type: 'rss', url: 'https://news.test/feed' });
	videos = subscribe(db, alice, { type: 'youtube', url: 'https://youtube.test/channel' }).source.id;
	addItems(db, news, [
		item('Election results are in', { excerpt: 'Who won.' }),
		item('Sponsored: the best VPN', { author: 'Ad Desk' }),
		item('Said and done', { excerpt: 'Nothing about the vote.' }),
		item('A quiet week', { content: '<p>The <b>election</b> is far away.</p>' })
	]);
	addItems(db, videos, [
		item('Watch this short', { videoKind: 'short' }),
		item('A long video', { videoKind: 'video' })
	]);
});

describe('matchesPhrase', () => {
	it('matches whole words in any case, and phrases across spaces', () => {
		expect(matchesPhrase('AI news today', 'ai')).toBe(true);
		expect(matchesPhrase('He said so', 'ai')).toBe(false);
		expect(matchesPhrase('Über-Wahl', 'über')).toBe(true);
		expect(matchesPhrase('the  best\nVPN deal', 'best vpn')).toBe(true);
		expect(matchesPhrase('C++ (and more)', 'c++')).toBe(true);
		expect(matchesPhrase('C++x', 'c++')).toBe(false);
		expect(matchesPhrase('anything', '  ')).toBe(false);
	});
});

describe('filter rules', () => {
	it('a mute word hides matching items at once, title and text, and search still finds them', () => {
		const preview = previewFilterRule(db, alice, [
			{ type: 'text', field: 'any', value: 'election' }
		]);
		expect(preview.count).toBe(2);
		expect(preview.items.map((i) => i.title)).toEqual(['Election results are in', 'A quiet week']);

		const rule = createFilterRule(
			db,
			alice,
			{ conditions: [{ type: 'text', field: 'any', value: ' election ' }] },
			NOW
		);
		expect(rule).toMatchObject({
			name: 'Mute “election” anywhere',
			description: '“election” anywhere',
			status: 'active',
			mutedCount: 2
		});
		expect(titles()).not.toContain('Election results are in');
		expect(titles()).not.toContain('A quiet week');
		expect(titles()).toContain('Said and done');
		expect(unreadCount(db, alice)).toBe(4);

		const [found] = searchItems(db, alice, { query: 'election results' });
		expect(found).toMatchObject({ mutedBy: rule.id, mutedByName: 'Mute “election” anywhere' });
		// Bob follows the same source and has no rules.
		expect(titles(bob)).toContain('Election results are in');
		expect(mutedBy('Election results are in', bob)).toBeNull();
	});

	it('mutes new items as they arrive, before the pipeline queues them', () => {
		const rule = createFilterRule(db, alice, {
			conditions: [{ type: 'text', field: 'title', value: 'sponsored' }]
		});
		const since = new Date(NOW.getTime() - DAY);
		db.delete(itemPipeline).run();
		addItems(db, news, [item('Sponsored: another deal'), item('Real news')]);
		expect(mutedBy('Sponsored: another deal')).toBe(rule.id);
		enqueueArrivals(db, { since });
		const queued = db
			.select({ itemId: itemPipeline.itemId })
			.from(itemPipeline)
			.where(eq(itemPipeline.userId, alice))
			.all()
			.map((row) => row.itemId);
		expect(queued).toContain(idOf('Real news'));
		expect(queued).not.toContain(idOf('Sponsored: another deal'));
		expect(queued).not.toContain(idOf('Sponsored: the best VPN'));
		// Bob gets it, and his copy goes into the pipeline.
		expect(
			db
				.select()
				.from(itemPipeline)
				.where(
					and(
						eq(itemPipeline.userId, bob),
						eq(itemPipeline.itemId, idOf('Sponsored: another deal'))
					)
				)
				.get()
		).toBeTruthy();
	});

	it('all conditions must hold: a source and words in the title', () => {
		const rule = createFilterRule(db, alice, {
			conditions: [
				{ type: 'source', sourceId: news },
				{ type: 'text', field: 'author', value: 'ad desk' }
			]
		});
		expect(rule.name).toBe('Mute “ad desk” by author and from The Daily');
		expect(rule.mutedCount).toBe(1);
		expect(mutedBy('Sponsored: the best VPN')).toBe(rule.id);
		addItems(db, videos, [item('Ad desk video', { author: 'Ad Desk' })]);
		expect(mutedBy('Ad desk video')).toBeNull();
	});

	it('mutes YouTube Shorts', () => {
		const rule = createFilterRule(db, alice, { conditions: [{ type: 'video', kind: 'short' }] });
		expect(rule).toMatchObject({ name: 'Mute YouTube Shorts', mutedCount: 1 });
		expect(titles()).not.toContain('Watch this short');
		expect(titles()).toContain('A long video');
	});

	it('pausing or deleting a rule brings its items back, unless another rule mutes them', () => {
		const vpn = createFilterRule(db, alice, {
			conditions: [{ type: 'text', field: 'any', value: 'vpn' }]
		});
		const sponsored = createFilterRule(db, alice, {
			name: 'No ads',
			conditions: [{ type: 'text', field: 'title', value: 'sponsored' }]
		});
		// The first rule muted it; the second has nothing left to mute.
		expect(mutedBy('Sponsored: the best VPN')).toBe(vpn.id);
		expect(sponsored.mutedCount).toBe(0);

		expect(updateFilterRule(db, alice, vpn.id, { enabled: false })).toMatchObject({
			status: 'paused',
			mutedCount: 0
		});
		expect(mutedBy('Sponsored: the best VPN')).toBe(sponsored.id);

		deleteFilterRule(db, alice, sponsored.id);
		expect(mutedBy('Sponsored: the best VPN')).toBeNull();
		expect(titles()).toContain('Sponsored: the best VPN');
		// It arrived just now and never went through the pipeline: it does now.
		expect(
			db
				.select({ status: itemPipeline.status })
				.from(itemPipeline)
				.where(
					and(
						eq(itemPipeline.userId, alice),
						eq(itemPipeline.itemId, idOf('Sponsored: the best VPN'))
					)
				)
				.get()
		).toEqual({ status: 'queued' });

		expect(updateFilterRule(db, alice, vpn.id, { enabled: true }).mutedCount).toBe(1);
		expect(listFilterRules(db, alice).map((r) => [r.name, r.mutedCount])).toEqual([
			['Mute “vpn” anywhere', 1]
		]);
	});

	it('renames a rule named after its conditions when they change, but keeps a chosen name', () => {
		const auto = createFilterRule(db, alice, {
			conditions: [{ type: 'text', field: 'any', value: 'election' }]
		});
		const changed = updateFilterRule(db, alice, auto.id, {
			conditions: [{ type: 'text', field: 'title', value: 'said' }]
		});
		expect(changed).toMatchObject({ name: 'Mute “said” in the title', mutedCount: 1 });
		expect(mutedBy('Election results are in')).toBeNull();
		expect(mutedBy('Said and done')).toBe(auto.id);

		const named = updateFilterRule(db, alice, auto.id, { name: 'Sayings' });
		expect(named.name).toBe('Sayings');
		expect(
			updateFilterRule(db, alice, auto.id, {
				conditions: [{ type: 'text', field: 'title', value: 'quiet' }]
			}).name
		).toBe('Sayings');
	});

	it('an expired rule stops muting, and the scheduler brings its items back', () => {
		const rule = createFilterRule(
			db,
			alice,
			{
				conditions: [{ type: 'text', field: 'any', value: 'election' }],
				expiresAt: new Date(NOW.getTime() + 7 * DAY)
			},
			NOW
		);
		expect(rule.mutedCount).toBe(2);
		expect(expireFilterRules(db, NOW)).toBe(0);

		const later = new Date(NOW.getTime() + 8 * DAY);
		expect(expireFilterRules(db, later)).toBe(2);
		expect(titles()).toContain('Election results are in');
		expect(listFilterRules(db, alice, later)[0]).toMatchObject({
			status: 'expired',
			mutedCount: 0
		});
		// Expired: new items aren't muted either.
		updateFilterRule(db, alice, rule.id, { expiresAt: new Date(Date.now() - 1000) });
		addItems(db, news, [item('More election news')]);
		expect(mutedBy('More election news')).toBeNull();
	});

	it('mutes everything from a source except items with the words', () => {
		const conditions: FilterCondition[] = [
			{ type: 'source', sourceId: news },
			{ type: 'text', field: 'any', value: 'election', negate: true }
		];
		expect(previewFilterRule(db, alice, conditions).count).toBe(2);
		const rule = createFilterRule(db, alice, { conditions }, NOW);
		expect(rule).toMatchObject({
			name: 'Mute from The Daily and without “election” anywhere',
			mutedCount: 2
		});
		expect(rule.conditions[1]).toEqual({
			type: 'text',
			field: 'any',
			value: 'election',
			negate: true
		});
		// The topic stays, the rest of the source goes; other sources aren't touched.
		expect(titles()).toEqual(
			expect.arrayContaining(['Election results are in', 'A quiet week', 'A long video'])
		);
		expect(mutedBy('Said and done')).toBe(rule.id);
		expect(mutedBy('Sponsored: the best VPN')).toBe(rule.id);

		addItems(db, news, [item('More election news'), item('Weather today')]);
		expect(mutedBy('More election news')).toBeNull();
		expect(mutedBy('Weather today')).toBe(rule.id);

		// In the title only: the election in "A quiet week" is in its text.
		updateFilterRule(db, alice, rule.id, {
			conditions: [conditions[0]!, { ...conditions[1]!, field: 'title' } as FilterCondition]
		});
		expect(mutedBy('A quiet week')).toBe(rule.id);
		expect(mutedBy('Election results are in')).toBeNull();
	});

	it('a new subscription’s items meet the user’s rules', () => {
		createFilterRule(db, bob, { conditions: [{ type: 'video', kind: 'short' }] });
		subscribe(db, bob, { type: 'youtube', url: 'https://youtube.test/channel' });
		expect(titles(bob)).toContain('A long video');
		expect(titles(bob)).not.toContain('Watch this short');
	});

	it('refuses rules that make no sense, and other users’ rules', () => {
		const invalid = (conditions: FilterCondition[]) =>
			expect(() => createFilterRule(db, alice, { conditions })).toThrow(FilterError);
		invalid([]);
		invalid([{ type: 'text', field: 'any', value: '  ' }]);
		invalid([{ type: 'text', field: 'any', value: '…' }]);
		invalid([{ type: 'text', field: 'any', value: 'x'.repeat(101) }]);
		invalid([{ type: 'source', sourceId: 'not-followed' }]);
		// "Without" words alone would mute nearly everything.
		invalid([{ type: 'text', field: 'any', value: 'rust', negate: true }]);
		invalid(Array.from({ length: 6 }, () => ({ type: 'video' as const, kind: 'live' as const })));

		const rule = createFilterRule(db, alice, { conditions: [{ type: 'video', kind: 'live' }] });
		expect(() => deleteFilterRule(db, bob, rule.id)).toThrow(
			expect.objectContaining({ kind: 'not_found' })
		);
		expect(() => updateFilterRule(db, bob, rule.id, { enabled: false })).toThrow(FilterError);
		expect(listFilterRules(db, bob)).toEqual([]);
	});

	it('a preview while editing counts the rule’s own items', () => {
		const rule = createFilterRule(db, alice, {
			conditions: [{ type: 'text', field: 'any', value: 'election' }]
		});
		const conditions = [{ type: 'text' as const, field: 'any' as const, value: 'election' }];
		expect(previewFilterRule(db, alice, conditions).count).toBe(0);
		expect(previewFilterRule(db, alice, conditions, { ruleId: rule.id }).count).toBe(2);
	});
});
