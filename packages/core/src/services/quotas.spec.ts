import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { aiBudget, costOverview, setAiBudget } from '../ai/ledger.ts';
import type { Db } from '../db/client.ts';
import { users } from '../db/schema.ts';
import { addItems } from './items.ts';
import { importSubscriptions } from './opml.ts';
import {
	assertStorage,
	DEFAULT_QUOTAS,
	defaultQuotas,
	forgetQuotaUsage,
	QuotaError,
	QuotaInputError,
	quotaUsage,
	quotasOf,
	setDefaultQuotas,
	setQuotaOverrides,
	storageBytes
} from './quotas.ts';
import { subscribe, unsubscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let bob: string;
let admin: string;

const feed = (n: number) => ({ type: 'rss' as const, url: `https://example.test/${n}.xml` });

beforeEach(() => {
	({ db } = testDb());
	forgetQuotaUsage();
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	admin = createUser(db, 'admin');
	db.update(users).set({ role: 'admin' }).where(eq(users.id, admin)).run();
});

describe('limits', () => {
	it('come from the instance’s defaults, an account’s own, and none for admins', () => {
		expect(quotasOf(db, alice)).toEqual(DEFAULT_QUOTAS);
		setDefaultQuotas(db, { maxSources: 50 });
		setQuotaOverrides(db, bob, { maxSources: 5, maxAiBudgetUsd: 2.5 });
		expect(quotasOf(db, alice)).toMatchObject({ maxSources: 50 });
		expect(quotasOf(db, bob)).toEqual({
			maxSources: 5,
			maxStorageMb: DEFAULT_QUOTAS.maxStorageMb,
			maxAiBudgetUsd: 2.5
		});
		// Null clears an account's own limit: the default applies again.
		setQuotaOverrides(db, bob, { maxSources: null });
		expect(quotasOf(db, bob)).toMatchObject({ maxSources: 50 });
		expect(quotasOf(db, admin)).toBeNull();
	});

	it('refuse values out of range', () => {
		expect(() => setDefaultQuotas(db, { maxSources: -1 })).toThrow(QuotaInputError);
		expect(() => setQuotaOverrides(db, bob, { maxAiBudgetUsd: 5000 })).toThrow(QuotaInputError);
		expect(defaultQuotas(db)).toEqual(DEFAULT_QUOTAS);
	});
});

describe('sources', () => {
	it('can’t be followed beyond the limit; those followed already stay', () => {
		setQuotaOverrides(db, alice, { maxSources: 2 });
		subscribe(db, alice, feed(1));
		subscribe(db, alice, feed(2));
		expect(() => subscribe(db, alice, feed(3))).toThrow(QuotaError);
		// Following one again is no new source.
		expect(() => subscribe(db, alice, feed(2))).not.toThrow();
		// Others' limits are their own.
		subscribe(db, bob, feed(3));

		// An admin lowers the limit: nothing is unfollowed, but nothing new is followed either.
		setQuotaOverrides(db, alice, { maxSources: 1 });
		expect(quotaUsage(db, alice).sources).toBe(2);
		expect(() => subscribe(db, alice, feed(4))).toThrow(/You follow 1 sources/);
	});

	it('don’t limit admins', () => {
		setDefaultQuotas(db, { maxSources: 0 });
		expect(() => subscribe(db, admin, feed(1))).not.toThrow();
		expect(() => subscribe(db, alice, feed(1))).toThrow(QuotaError);
	});

	it('an import follows what fits and lists the rest with the reason', () => {
		setQuotaOverrides(db, alice, { maxSources: 2 });
		const result = importSubscriptions(
			db,
			alice,
			[1, 2, 3].map((n) => ({ ...feed(n), tags: [] }))
		);
		expect(result.added).toHaveLength(2);
		expect(result.refused).toEqual([
			expect.objectContaining({ url: feed(3).url, reason: expect.stringContaining('2 sources') })
		]);
	});
});

describe('storage', () => {
	it('counts the text of sources only the account follows, not shared ones', () => {
		const own = subscribe(db, alice, feed(1)).source.id;
		const shared = subscribe(db, alice, feed(2)).source.id;
		subscribe(db, bob, feed(2));
		addItems(db, own, [
			{ guid: 'a', title: 'Hi', content: 'x'.repeat(1000), publishedAt: new Date() }
		]);
		addItems(db, shared, [
			{ guid: 'b', title: 'Yo', content: 'y'.repeat(5000), publishedAt: new Date() }
		]);
		expect(storageBytes(db, alice)).toBe(1002);
		expect(storageBytes(db, bob)).toBe(0);
		// Bob leaves: the shared source is Alice's alone now.
		unsubscribe(db, bob, subscribe(db, bob, feed(2)).subscription.id);
		expect(storageBytes(db, alice)).toBe(6004);
	});

	it('refuses new sources and links once full', () => {
		setQuotaOverrides(db, alice, { maxStorageMb: 0 });
		expect(() => assertStorage(db, alice)).toThrow(/keeps 0 MB/);
		expect(() => subscribe(db, alice, feed(1))).toThrow(QuotaError);
		expect(() => assertStorage(db, admin)).not.toThrow();
	});

	it('frees up at once when the account unfollows a source', () => {
		const { source, subscription } = subscribe(db, alice, feed(1));
		addItems(db, source.id, [
			{ guid: 'a', title: 'Big', content: 'x'.repeat(2 * 1024 * 1024), publishedAt: new Date() }
		]);
		setQuotaOverrides(db, alice, { maxStorageMb: 1 });
		// Following counted (and cached) the account's text before the item came in.
		forgetQuotaUsage(alice);
		expect(() => assertStorage(db, alice)).toThrow(QuotaError);
		unsubscribe(db, alice, subscription.id);
		expect(() => assertStorage(db, alice)).not.toThrow();
	});
});

describe('the AI budget', () => {
	it('can’t be set above the account’s limit, and a lowered limit caps the budget set before', () => {
		setAiBudget(db, alice, 8);
		expect(() => setAiBudget(db, alice, 20)).toThrow(QuotaError);
		expect(aiBudget(db, alice)).toBe(8);

		setQuotaOverrides(db, alice, { maxAiBudgetUsd: 3 });
		expect(aiBudget(db, alice)).toBe(3);
		expect(costOverview(db, alice, new Date())).toMatchObject({ budgetUsd: 3, budgetLimitUsd: 3 });
	});

	it('has no limit for admins', () => {
		expect(setAiBudget(db, admin, 200)).toBe(200);
		expect(costOverview(db, admin, new Date()).budgetLimitUsd).toBeNull();
	});
});
