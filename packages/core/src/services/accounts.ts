// Accounts on a shared instance (SI-563): the admin's list of accounts with what each uses,
// suspending and reactivating them, a user's export of their data, and deleting an account
// with everything it owns. docs/accounts.md
import { and, count, desc, eq, inArray, max, ne, sql } from 'drizzle-orm';
import { startOfMonth } from '../ai/calendar.ts';
import { spentBetween } from '../ai/ledger.ts';
import { IMMEDIATE, type Db } from '../db/client.ts';
import {
	ACCOUNT_STATUSES,
	items,
	sessions,
	sources,
	subscriptions,
	subscriptionTags,
	userItems,
	users,
	verifications
} from '../db/schema.ts';
import { forgetImportJobs } from './import-jobs.ts';
import {
	forgetQuotaUsage,
	overQuota,
	quotaOverrides,
	quotaUsage,
	type QuotaKind
} from './quotas.ts';

export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export class AccountError extends Error {
	readonly kind: 'not_found' | 'last_admin' | 'self';
	constructor(kind: AccountError['kind'], message: string) {
		super(message);
		this.name = 'AccountError';
		this.kind = kind;
	}
}

export interface AccountSummary {
	id: string;
	name: string;
	email: string;
	username: string | null;
	role: 'user' | 'admin';
	status: AccountStatus;
	createdAt: Date;
	/** The newest session's last use: about when the account was last used in a browser. */
	lastSeenAt: Date | null;
	sources: number;
	storageBytes: number;
	/** AI spend this calendar month (UTC), in US dollars. */
	aiSpentUsd: number;
	/** The limits that apply; null for an admin, who has none. */
	limits: { maxSources: number; maxStorageMb: number; maxAiBudgetUsd: number } | null;
	/** The account's own limits, where an admin set them. */
	overrides: {
		maxSources: number | null;
		maxStorageMb: number | null;
		maxAiBudgetUsd: number | null;
	};
	/** Limits the account is over now, after an admin lowered one. */
	over: QuotaKind[];
}

/** Every account, oldest first, with what it uses. For admins. */
export function listAccounts(db: Db, now = new Date()): AccountSummary[] {
	return summaries(db, now);
}

/** One account with what it uses. For admins. */
export function getAccount(db: Db, userId: string, now = new Date()): AccountSummary {
	const [account] = summaries(db, now, userId);
	if (!account) throw new AccountError('not_found', 'No such account.');
	return account;
}

function summaries(db: Db, now: Date, userId?: string): AccountSummary[] {
	const monthStart = startOfMonth(now, 'UTC');
	const lastSeen = new Map(
		db
			.select({ userId: sessions.userId, at: max(sessions.updatedAt) })
			.from(sessions)
			.where(userId ? eq(sessions.userId, userId) : undefined)
			.groupBy(sessions.userId)
			.all()
			.map((row) => [row.userId, row.at])
	);
	return db
		.select({
			id: users.id,
			name: users.name,
			email: users.email,
			username: users.displayUsername,
			role: users.role,
			status: users.status,
			createdAt: users.createdAt
		})
		.from(users)
		.where(userId ? eq(users.id, userId) : undefined)
		.orderBy(users.createdAt)
		.all()
		.map((user) => {
			const usage = quotaUsage(db, user.id);
			return {
				...user,
				lastSeenAt: lastSeen.get(user.id) ?? null,
				sources: usage.sources,
				storageBytes: usage.storageBytes,
				aiSpentUsd: spentBetween(db, user.id, monthStart),
				limits: usage.limits,
				overrides: quotaOverrides(db, user.id),
				over: overQuota(usage)
			};
		});
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

function activeAdmins(db: Db | Tx, except: string) {
	return (
		db
			.select({ n: count() })
			.from(users)
			.where(and(eq(users.role, 'admin'), eq(users.status, 'active'), ne(users.id, except)))
			.get()?.n ?? 0
	);
}

/**
 * Suspends or reactivates an account. Suspending ends its sessions: it can't log in or use its
 * tokens and starred feed, and the pipeline makes no paid calls for it. Nothing is deleted. An
 * admin can't suspend themselves, nor the last active admin.
 */
export function setAccountStatus(
	db: Db,
	actorId: string,
	userId: string,
	status: 'active' | 'suspended'
): AccountStatus {
	if (status === 'suspended' && userId === actorId) {
		throw new AccountError('self', 'You can’t suspend your own account.');
	}
	return db.transaction((tx) => {
		const user = tx.select({ role: users.role }).from(users).where(eq(users.id, userId)).get();
		if (!user) throw new AccountError('not_found', 'No such account.');
		if (status === 'suspended' && user.role === 'admin' && activeAdmins(tx, userId) === 0) {
			throw new AccountError('last_admin', 'The last admin can’t be suspended.');
		}
		tx.update(users).set({ status }).where(eq(users.id, userId)).run();
		if (status === 'suspended') tx.delete(sessions).where(eq(sessions.userId, userId)).run();
		return status;
	}, IMMEDIATE);
}

/**
 * Columns an export leaves out, by table: secrets, which would let whoever holds the file act as
 * the account, and their hashes. Everything else a user owns is in it.
 */
export const EXPORT_OMITS: Record<string, string[]> = {
	sessions: ['token'],
	accounts: ['password', 'access_token', 'refresh_token', 'id_token'],
	api_tokens: ['hash'],
	feed_tokens: ['hash'],
	integrations: ['credentials'],
	user_model_keys: ['credentials']
};

/** Tables with a user_id column: the ones an account owns rows in. */
export function userOwnedTables(db: Db): string[] {
	const tables = db.all<{ name: string }>(
		sql`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and substr(name, 1, 2) != '__' order by name`
	);
	return tables
		.filter(({ name }) =>
			db
				.all<{ name: string }>(sql`select name from pragma_table_info(${name})`)
				.some((column) => column.name === 'user_id')
		)
		.map(({ name }) => name);
}

export interface AccountExport {
	format: 'hotaru-account';
	version: 1;
	exportedAt: string;
	account: {
		id: string;
		name: string;
		email: string;
		username: string | null;
		role: string;
		createdAt: string;
	};
	/** The sources the account follows, as fetched: address, type and title. */
	sources: Record<string, unknown>[];
	/** Which of its tags each subscription carries. */
	subscriptionTags: Record<string, unknown>[];
	/** The items in the account's stream, with its state on each (user_items holds the state). */
	items: Record<string, unknown>[];
	/** Every row the account owns, by table, without secrets (EXPORT_OMITS). */
	tables: Record<string, Record<string, unknown>[]>;
}

/**
 * Everything Hotaru keeps for the account, as JSON (GDPR, SI-563). The chat's messages are kept
 * by pi-durable, not here; the API adds them (docs/accounts.md#export).
 */
export function exportAccount(db: Db, userId: string, now = new Date()): AccountExport {
	const user = db.select().from(users).where(eq(users.id, userId)).get();
	if (!user) throw new AccountError('not_found', 'No such account.');

	const tables: AccountExport['tables'] = {};
	for (const name of userOwnedTables(db)) {
		const omit = new Set(EXPORT_OMITS[name] ?? []);
		tables[name] = db
			.all<Record<string, unknown>>(
				sql`select * from ${sql.identifier(name)} where user_id = ${userId}`
			)
			.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !omit.has(key))));
	}

	const followed = db
		.select({ id: subscriptions.id, sourceId: subscriptions.sourceId })
		.from(subscriptions)
		.where(eq(subscriptions.userId, userId))
		.all();
	const sourceIds = followed.map((s) => s.sourceId);
	const subscriptionIds = followed.map((s) => s.id);

	return {
		format: 'hotaru-account',
		version: 1,
		exportedAt: now.toISOString(),
		account: {
			id: user.id,
			name: user.name,
			email: user.email,
			username: user.displayUsername,
			role: user.role,
			createdAt: user.createdAt.toISOString()
		},
		sources: sourceIds.length
			? db
					.select({
						id: sources.id,
						type: sources.type,
						url: sources.url,
						title: sources.title,
						siteUrl: sources.siteUrl,
						config: sources.config
					})
					.from(sources)
					.where(inArray(sources.id, sourceIds))
					.all()
			: [],
		subscriptionTags: subscriptionIds.length
			? db
					.select()
					.from(subscriptionTags)
					.where(inArray(subscriptionTags.subscriptionId, subscriptionIds))
					.all()
			: [],
		items: db
			.select({
				id: items.id,
				sourceId: items.sourceId,
				url: items.url,
				title: items.title,
				author: items.author,
				publishedAt: items.publishedAt
			})
			.from(userItems)
			.innerJoin(items, eq(items.id, userItems.itemId))
			.where(eq(userItems.userId, userId))
			.orderBy(desc(userItems.publishedAt))
			.all(),
		tables
	};
}

export interface DeletedAccount {
	/** Sources nobody follows any more, removed with their items. */
	sources: number;
}

/**
 * Deletes the account and everything it owns: every row with its user_id (the foreign keys
 * cascade), its links source, its password-reset tokens, and the sources only it followed, with
 * their items, unless another account kept one of those items starred. The last active admin
 * can't be deleted. The chat's messages in durable.db can't be deleted yet: they stay there,
 * no longer linked to anyone (docs/accounts.md#deleting-an-account).
 */
export function deleteAccount(db: Db, userId: string): DeletedAccount {
	const result = db.transaction((tx) => {
		const user = tx.select({ role: users.role }).from(users).where(eq(users.id, userId)).get();
		if (!user) throw new AccountError('not_found', 'No such account.');
		if (user.role === 'admin' && activeAdmins(tx, userId) === 0) {
			throw new AccountError('last_admin', 'The last admin can’t be deleted.');
		}
		const followed = tx
			.select({ sourceId: subscriptions.sourceId })
			.from(subscriptions)
			.where(eq(subscriptions.userId, userId))
			.all()
			.map((s) => s.sourceId);

		// Better Auth's password-reset tokens: the identifier names the token, the value the user.
		tx.delete(verifications).where(eq(verifications.value, userId)).run();
		tx.delete(users).where(eq(users.id, userId)).run();

		let removed = 0;
		for (const ids of chunks(followed, 500)) {
			removed += tx
				.delete(sources)
				.where(
					and(
						inArray(sources.id, ids),
						sql`not exists (select 1 from ${subscriptions} where ${subscriptions.sourceId} = ${sources.id})`,
						sql`not exists (select 1 from ${userItems} join ${items} on ${items.id} = ${userItems.itemId} where ${items.sourceId} = ${sources.id})`
					)
				)
				.run().changes;
		}
		return { sources: removed };
	}, IMMEDIATE);
	forgetQuotaUsage(userId);
	forgetImportJobs(userId);
	return result;
}

function chunks<T>(list: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
	return out;
}
