import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { checkAnswers, items } from '../db/schema.ts';
import {
	answerApplies,
	CheckError,
	checkAnswersFor,
	checkFingerprint,
	createCheck,
	deleteCheck,
	enabledCheckSpecs,
	listChecks,
	MAX_CHECKS,
	storeCheckAnswers,
	updateCheck,
	type CheckInput
} from './checks.ts';
import { addItems } from './items.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let bob: string;
const NOW = new Date(Date.UTC(2026, 10, 15, 12));

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

const politics: CheckInput = {
	name: 'Politics',
	icon: 'scale',
	type: 'scale',
	question: 'Is this article politically left- or right-leaning?',
	low: 'Left',
	high: 'Right'
};
const sponsored: CheckInput = {
	name: 'Sponsored',
	icon: 'badge-dollar-sign',
	type: 'yesno',
	question: 'Is this a sponsored post or an ad?'
};
const camp: CheckInput = {
	name: 'Camp',
	icon: 'users',
	type: 'choice',
	question: 'Which camp does the author belong to?',
	options: ['Optimists', 'Skeptics', 'Doomers']
};

function item(userId = alice) {
	const { source } = subscribe(db, userId, { type: 'rss', url: 'https://example.test/feed' });
	addItems(db, source.id, [
		{ guid: 'g1', url: 'https://example.test/1', title: 'One', publishedAt: NOW }
	]);
	return db.select({ id: items.id }).from(items).where(eq(items.guid, 'g1')).get()!.id;
}

const answer = (check: { id: string } & Parameters<typeof checkFingerprint>[0], value: number) => ({
	checkId: check.id,
	asked: checkFingerprint(check),
	applies: check.type === 'yesno' ? null : 0.9,
	value,
	choice: check.type === 'choice' ? 1 : null
});

describe('checks', () => {
	it('creates the three types with their defaults, in order', () => {
		createCheck(db, alice, politics);
		createCheck(db, alice, sponsored);
		createCheck(db, alice, camp);
		const list = listChecks(db, alice);
		expect(list.map((c) => [c.name, c.position])).toEqual([
			['Politics', 0],
			['Sponsored', 1],
			['Camp', 2]
		]);
		expect(list[0]).toMatchObject({ levels: 5, colors: 'sides', options: null });
		expect(list[1]).toMatchObject({ low: 'No', high: 'Yes', levels: null, colors: 'low_good' });
		expect(list[2]).toMatchObject({
			low: null,
			high: null,
			options: ['Optimists', 'Skeptics', 'Doomers']
		});
		expect(listChecks(db, bob)).toEqual([]);
	});

	it('refuses what it can’t ask', () => {
		const invalid = (input: Partial<CheckInput>) =>
			expect(() => createCheck(db, alice, { ...politics, ...input })).toThrow(CheckError);
		invalid({ name: ' ' });
		invalid({ icon: 'rocket-launcher' });
		invalid({ high: '' });
		invalid({ levels: 11 });
		invalid({ levels: 1.5 });
		invalid({ type: 'choice', options: ['Only one'] });
		invalid({ type: 'choice', options: ['A', 'a'] });
		invalid({ question: 'x'.repeat(301) });
	});

	it('allows up to the limit per user', () => {
		for (let i = 0; i < MAX_CHECKS; i++) createCheck(db, alice, { ...sponsored, name: `S${i}` });
		expect(() => createCheck(db, alice, sponsored)).toThrow(/up to 10/);
		expect(() => createCheck(db, bob, sponsored)).not.toThrow();
	});

	it('keeps answers on a new name or icon, and drops them when the question changes', () => {
		const check = createCheck(db, alice, politics);
		const id = item();
		storeCheckAnswers(db, alice, id, 'jev', [answer(check, 0.25)], NOW);
		updateCheck(db, alice, check.id, { name: 'Leaning', icon: 'compass', colors: 'high_good' });
		expect(checkAnswersFor(db, alice, [id]).get(id)).toHaveLength(1);
		updateCheck(db, alice, check.id, { high: 'Conservative' });
		expect(checkAnswersFor(db, alice, [id]).get(id)).toBeUndefined();
	});

	it('changes the type with that type’s defaults', () => {
		const check = createCheck(db, alice, camp);
		const changed = updateCheck(db, alice, check.id, { type: 'yesno' });
		expect(changed).toMatchObject({ type: 'yesno', low: 'No', high: 'Yes', options: null });
	});

	it('stores answers idempotently, and skips one for a check that changed since it was asked', () => {
		const check = createCheck(db, alice, politics);
		const yes = createCheck(db, alice, sponsored);
		const id = item();
		const stale = { ...answer(check, 0.9), asked: 'something-else' };
		storeCheckAnswers(db, alice, id, 'jev', [stale, answer(yes, 0.8)], NOW);
		storeCheckAnswers(db, alice, id, 'jev', [stale, answer(yes, 0.7)], NOW);
		expect(checkAnswersFor(db, alice, [id]).get(id)).toEqual([
			{ checkId: yes.id, applies: null, value: 0.7, choice: null }
		]);
	});

	it('leaves out answers of turned-off checks, and deletes answers with their check', () => {
		const check = createCheck(db, alice, sponsored);
		const id = item();
		storeCheckAnswers(db, alice, id, 'jev', [answer(check, 0.9)], NOW);
		updateCheck(db, alice, check.id, { enabled: false });
		expect(checkAnswersFor(db, alice, [id]).size).toBe(0);
		expect(enabledCheckSpecs(db, alice)).toEqual([]);
		deleteCheck(db, alice, check.id);
		expect(
			db
				.select()
				.from(checkAnswers)
				.where(and(eq(checkAnswers.userId, alice)))
				.all()
		).toEqual([]);
		expect(() => deleteCheck(db, alice, check.id)).toThrow(CheckError);
	});

	it('never shows or changes another user’s check', () => {
		const check = createCheck(db, alice, sponsored);
		expect(() => updateCheck(db, bob, check.id, { name: 'Mine' })).toThrow(CheckError);
		expect(() => deleteCheck(db, bob, check.id)).toThrow(CheckError);
	});

	it('shows an answer when the check applies', () => {
		expect(answerApplies({ applies: null })).toBe(true);
		expect(answerApplies({ applies: 0.5 })).toBe(true);
		expect(answerApplies({ applies: 0.2 })).toBe(false);
	});
});
