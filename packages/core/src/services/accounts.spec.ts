import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { withinBudget } from '../ai/ledger.ts';
import type { Db } from '../db/client.ts';
import { sessions, sources, users, verifications } from '../db/schema.ts';
import {
	AccountError,
	deleteAccount,
	EXPORT_OMITS,
	exportAccount,
	listAccounts,
	setAccountStatus,
	userOwnedTables
} from './accounts.ts';
import { createApiToken } from './api-tokens.ts';
import { rotateFeedToken } from './feed-tokens.ts';
import { addItems, updateItemState } from './items.ts';
import { createKeyword } from './keywords.ts';
import { setQuotaOverrides } from './quotas.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let sqlite: ReturnType<typeof testDb>['sqlite'];
let alice: string;
let bob: string;
let admin: string;

const NOW = new Date('2026-11-23T12:00:00Z');

beforeEach(() => {
	({ db, sqlite } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
	admin = createUser(db, 'admin');
	db.update(users).set({ role: 'admin' }).where(eq(users.id, admin)).run();
});

function session(userId: string) {
	db.insert(sessions)
		.values({
			id: crypto.randomUUID(),
			token: crypto.randomUUID(),
			userId,
			expiresAt: new Date(NOW.getTime() + 86_400_000)
		})
		.run();
}

/** Alice follows a source of her own and one she shares with Bob, with an item in each. */
function seed() {
	const own = subscribe(db, alice, { type: 'rss', url: 'https://alice.test/feed.xml' }).source.id;
	const shared = subscribe(db, alice, {
		type: 'rss',
		url: 'https://shared.test/feed.xml',
		tags: ['News']
	}).source.id;
	subscribe(db, bob, { type: 'rss', url: 'https://shared.test/feed.xml' });
	addItems(db, own, [{ guid: 'a', title: 'Alice only', publishedAt: NOW }]);
	addItems(db, shared, [{ guid: 'b', title: 'Shared', publishedAt: NOW }]);
	const itemId = (sqlite.prepare('select id from items where guid = ?').get('a') as { id: string })
		.id;
	updateItemState(db, alice, itemId, { starred: true });
	createKeyword(db, alice, { name: 'svelte', weight: 20 });
	createApiToken(db, alice, { name: 'CLI', scope: 'read' });
	rotateFeedToken(db, alice, 'starred');
	setQuotaOverrides(db, alice, { maxSources: 10 });
	session(alice);
	db.insert(verifications)
		.values({ id: 'v', identifier: 'reset-password:x', value: alice, expiresAt: NOW })
		.run();
	return { own, shared, itemId };
}

describe('the account list', () => {
	it('shows every account with what it uses', () => {
		seed();
		const accounts = listAccounts(db, NOW);
		expect(accounts.map((a) => a.name)).toEqual(['alice', 'bob', 'admin']);
		expect(accounts[0]).toMatchObject({
			sources: 2,
			limits: { maxSources: 10 },
			overrides: { maxSources: 10, maxStorageMb: null },
			over: []
		});
		expect(accounts[0]!.lastSeenAt).toBeInstanceOf(Date);
		expect(accounts[2]).toMatchObject({ role: 'admin', limits: null });
	});
});

describe('suspending', () => {
	it('ends the sessions and stops paid calls; reactivating lets the account back in', () => {
		session(alice);
		expect(withinBudget(db, alice, NOW)).toBe(true);
		setAccountStatus(db, admin, alice, 'suspended');
		expect(db.select().from(sessions).where(eq(sessions.userId, alice)).all()).toEqual([]);
		expect(withinBudget(db, alice, NOW)).toBe(false);
		setAccountStatus(db, admin, alice, 'active');
		expect(withinBudget(db, alice, NOW)).toBe(true);
	});

	it('never locks out the last admin, nor yourself', () => {
		expect(() => setAccountStatus(db, admin, admin, 'suspended')).toThrow(/your own/);
		expect(() => setAccountStatus(db, alice, admin, 'suspended')).toThrow(AccountError);
		expect(() => setAccountStatus(db, admin, 'nobody', 'active')).toThrow(/No such/);
	});
});

describe('the export', () => {
	it('has every table the account owns rows in, without secrets', () => {
		seed();
		const data = exportAccount(db, alice, NOW);
		expect(Object.keys(data.tables).sort()).toEqual(userOwnedTables(db).sort());
		expect(data.tables.keywords).toEqual([expect.objectContaining({ name: 'svelte' })]);
		expect(data.sources.map((s) => s.url).sort()).toEqual([
			'https://alice.test/feed.xml',
			'https://shared.test/feed.xml'
		]);
		expect(data.items.map((i) => i.title).sort()).toEqual(['Alice only', 'Shared']);
		expect(data.subscriptionTags).toHaveLength(1);
		for (const [table, columns] of Object.entries(EXPORT_OMITS)) {
			for (const row of data.tables[table] ?? []) {
				for (const column of columns) expect(row, `${table}.${column}`).not.toHaveProperty(column);
			}
		}
		expect(data.tables.api_tokens).toHaveLength(1);
		expect(JSON.stringify(data)).not.toContain('bob');
	});
});

describe('deleting an account', () => {
	it('leaves no row that names the account, and removes what only it followed', () => {
		const { own, shared } = seed();
		expect(deleteAccount(db, alice)).toEqual({ sources: 1 });

		const tables = sqlite
			.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
			.all() as { name: string }[];
		for (const { name } of tables) {
			const rows = sqlite.prepare(`select * from "${name}"`).all();
			expect(JSON.stringify(rows), name).not.toContain(alice);
		}
		const left = db
			.select({ id: sources.id })
			.from(sources)
			.all()
			.map((s) => s.id);
		expect(left).toContain(shared);
		expect(left).not.toContain(own);
	});

	it('keeps a source when another account still has one of its items starred', () => {
		const { own, itemId } = seed();
		// Bob followed Alice's source once and starred an item; then he unfollowed it.
		const { subscription } = subscribe(db, bob, {
			type: 'rss',
			url: 'https://alice.test/feed.xml'
		});
		updateItemState(db, bob, itemId, { starred: true });
		sqlite.prepare('delete from subscriptions where id = ?').run(subscription.id);
		deleteAccount(db, alice);
		expect(db.select().from(sources).where(eq(sources.id, own)).all()).toHaveLength(1);
	});

	it('never deletes the last admin', () => {
		expect(() => deleteAccount(db, admin)).toThrow(/last admin/);
		const second = createUser(db, 'second');
		db.update(users).set({ role: 'admin' }).where(eq(users.id, second)).run();
		expect(() => deleteAccount(db, admin)).not.toThrow();
	});
});
