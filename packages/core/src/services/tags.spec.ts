import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { tags } from '../db/schema.ts';
import { editSubscription, listSubscriptions, MAX_TAGS, subscribe } from './sources.ts';
import {
	createTag,
	deleteTag,
	getTag,
	listTagCounts,
	mergeTags,
	renameTag,
	TagError
} from './tags.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let bob: string;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

const follow = (userId: string, n: number, tagNames: string[] = []) =>
	subscribe(db, userId, { type: 'rss', url: `https://example.test/${n}`, tags: tagNames })
		.subscription.id;

const tagsOf = (userId: string) =>
	Object.fromEntries(listSubscriptions(db, userId).map((s) => [s.url.split('/').pop(), s.tags]));

const idOf = (userId: string, name: string) =>
	listTagCounts(db, userId).find((t) => t.name === name)!.id;

/** The TagError a call throws. */
function refusal(call: () => unknown): TagError {
	try {
		call();
	} catch (e) {
		if (e instanceof TagError) return e;
		throw e;
	}
	throw new Error('Expected a TagError');
}

describe('listTagCounts', () => {
	it('counts the sources of each tag, per user, by name', () => {
		follow(alice, 1, ['tech', 'News']);
		follow(alice, 2, ['News']);
		follow(bob, 1, ['News']);
		expect(listTagCounts(db, alice)).toMatchObject([
			{ name: 'News', sourceCount: 2 },
			{ name: 'tech', sourceCount: 1 }
		]);
		expect(listTagCounts(db, bob)).toMatchObject([{ name: 'News', sourceCount: 1 }]);
	});
});

describe('createTag', () => {
	it('creates a tag on the chosen sources', () => {
		const a = follow(alice, 1);
		const b = follow(alice, 2);
		follow(alice, 3);
		const tag = createTag(db, alice, { name: '  Long   reads ', subscriptionIds: [a, b, a] });
		expect(tag).toMatchObject({ name: 'Long reads', sourceCount: 2 });
		expect(tagsOf(alice)).toEqual({ '1': ['Long reads'], '2': ['Long reads'], '3': [] });
	});

	it('needs a name and at least one source', () => {
		const a = follow(alice, 1);
		expect(refusal(() => createTag(db, alice, { name: ' ', subscriptionIds: [a] })).kind).toBe(
			'invalid'
		);
		expect(refusal(() => createTag(db, alice, { name: 'x', subscriptionIds: [] })).kind).toBe(
			'invalid'
		);
		expect(refusal(() => createTag(db, alice, { name: 'a,b', subscriptionIds: [a] })).kind).toBe(
			'invalid'
		);
	});

	it('refuses a name that exists in any case', () => {
		const a = follow(alice, 1, ['News']);
		const error = refusal(() => createTag(db, alice, { name: 'NEWS', subscriptionIds: [a] }));
		expect(error.kind).toBe('conflict');
		expect(error.conflict).toMatchObject({ name: 'News' });
	});

	it('only tags the user’s own sources', () => {
		const theirs = follow(bob, 1);
		expect(
			refusal(() => createTag(db, alice, { name: 'Mine', subscriptionIds: [theirs] })).kind
		).toBe('not_found');
		expect(listTagCounts(db, bob)).toEqual([]);
	});

	it('refuses a source that already carries the most tags', () => {
		const names = Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`);
		const full = follow(alice, 1, names);
		expect(
			refusal(() => createTag(db, alice, { name: 'One more', subscriptionIds: [full] })).kind
		).toBe('too_many');
	});
});

describe('renameTag', () => {
	it('renames, keeping the sources', () => {
		follow(alice, 1, ['tech']);
		const tag = renameTag(db, alice, idOf(alice, 'tech'), 'Technology');
		expect(tag).toMatchObject({ name: 'Technology', sourceCount: 1 });
		expect(tagsOf(alice)).toEqual({ '1': ['Technology'] });
	});

	it('allows a change of case only', () => {
		follow(alice, 1, ['tech']);
		expect(renameTag(db, alice, idOf(alice, 'tech'), 'Tech').name).toBe('Tech');
	});

	it('refuses a name another tag has, in any case, unless asked to merge', () => {
		follow(alice, 1, ['tech']);
		follow(alice, 2, ['Technology', 'tech']);
		follow(alice, 3, ['Technology']);
		const tech = idOf(alice, 'tech');
		const technology = idOf(alice, 'Technology');

		const error = refusal(() => renameTag(db, alice, tech, 'technology'));
		expect(error.kind).toBe('conflict');
		expect(error.conflict).toMatchObject({ id: technology, name: 'Technology' });

		const merged = renameTag(db, alice, tech, 'technology', { merge: true });
		expect(merged).toMatchObject({ id: technology, name: 'technology', sourceCount: 3 });
		expect(tagsOf(alice)).toEqual({
			'1': ['technology'],
			'2': ['technology'],
			'3': ['technology']
		});
		expect(getTag(db, alice, tech)).toBeUndefined();
	});

	it('only renames the user’s own tags', () => {
		follow(bob, 1, ['News']);
		expect(refusal(() => renameTag(db, alice, idOf(bob, 'News'), 'Mine')).kind).toBe('not_found');
	});

	it('doesn’t see another user’s tag as a conflict', () => {
		follow(alice, 1, ['tech']);
		follow(bob, 1, ['Tech']);
		expect(renameTag(db, alice, idOf(alice, 'tech'), 'Tech').name).toBe('Tech');
	});
});

describe('mergeTags', () => {
	it('merges several tags into a new name', () => {
		follow(alice, 1, ['js']);
		follow(alice, 2, ['JavaScript', 'js']);
		follow(alice, 3, ['ts', 'Other']);
		const merged = mergeTags(
			db,
			alice,
			[idOf(alice, 'js'), idOf(alice, 'JavaScript'), idOf(alice, 'ts')],
			'Web'
		);
		expect(merged).toMatchObject({ name: 'Web', sourceCount: 3 });
		expect(tagsOf(alice)).toEqual({ '1': ['Web'], '2': ['Web'], '3': ['Other', 'Web'] });
		expect(listTagCounts(db, alice).map((t) => t.name)).toEqual(['Other', 'Web']);
	});

	it('merges into a tag that already has the name, keeping its id', () => {
		follow(alice, 1, ['js']);
		follow(alice, 2, ['Web']);
		const web = idOf(alice, 'Web');
		const merged = mergeTags(db, alice, [idOf(alice, 'js')], 'WEB');
		expect(merged).toMatchObject({ id: web, name: 'WEB', sourceCount: 2 });
		expect(db.select().from(tags).all()).toHaveLength(1);
	});

	it('refuses tags that aren’t the user’s', () => {
		follow(alice, 1, ['js']);
		follow(bob, 1, ['ts']);
		expect(
			refusal(() => mergeTags(db, alice, [idOf(alice, 'js'), idOf(bob, 'ts')], 'Web')).kind
		).toBe('not_found');
		expect(tagsOf(bob)).toEqual({ '1': ['ts'] });
	});
});

describe('deleteTag', () => {
	it('removes the tag from every source; the sources stay', () => {
		follow(alice, 1, ['News', 'Tech']);
		follow(alice, 2, ['News']);
		expect(deleteTag(db, alice, idOf(alice, 'News'))).toBe(true);
		expect(tagsOf(alice)).toEqual({ '1': ['Tech'], '2': [] });
		expect(listTagCounts(db, alice).map((t) => t.name)).toEqual(['Tech']);
	});

	it('only deletes the user’s own tags', () => {
		follow(bob, 1, ['News']);
		expect(deleteTag(db, alice, idOf(bob, 'News'))).toBe(false);
		expect(tagsOf(bob)).toEqual({ '1': ['News'] });
	});
});

describe('the last source', () => {
	it('takes a tag with it, also one made on the Tags page', () => {
		const a = follow(alice, 1);
		createTag(db, alice, { name: 'Later', subscriptionIds: [a] });
		editSubscription(db, alice, a, { tags: [] });
		expect(listTagCounts(db, alice)).toEqual([]);
	});
});
