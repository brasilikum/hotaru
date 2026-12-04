// Per-account quotas (SI-563): how many sources an account may follow, how much text Hotaru may
// keep only for it, and how high it may set its monthly AI budget. An admin sets the instance's
// defaults and an account's own limits. Admins have none. docs/accounts.md#quotas
import { count, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { instanceSettings, subscriptions, userModelKeys, userQuotas, users } from '../db/schema.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const QUOTA_KINDS = ['sources', 'storage', 'aiBudget'] as const;
export type QuotaKind = (typeof QUOTA_KINDS)[number];

export interface Quotas {
	/** Sources the account may follow. */
	maxSources: number;
	/** Megabytes of text kept only for this account. */
	maxStorageMb: number;
	/** The highest monthly AI budget the account may set, in US dollars. */
	maxAiBudgetUsd: number;
}

/** An account's limits: null where it has none (admins) or none of its own (overrides). */
export type QuotaOverrides = { [K in keyof Quotas]: number | null };

/**
 * The defaults of a new instance. Generous for one reader with hundreds of feeds, so the limits
 * stop runaway use, not normal reading.
 */
export const DEFAULT_QUOTAS: Quotas = { maxSources: 1500, maxStorageMb: 500, maxAiBudgetUsd: 10 };

/** The highest limits an admin may set, so a typo can't lift one by orders of magnitude. */
export const QUOTA_CEILINGS: Quotas = {
	maxSources: 100_000,
	maxStorageMb: 100_000,
	maxAiBudgetUsd: 1000
};

const SETTINGS_KEY = 'quotas';

export class QuotaError extends Error {
	readonly kind: QuotaKind;
	readonly limit: number;
	constructor(kind: QuotaKind, limit: number, message: string) {
		super(message);
		this.name = 'QuotaError';
		this.kind = kind;
		this.limit = limit;
	}
}

/** An invalid limit, from an admin's input. */
export class QuotaInputError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'QuotaInputError';
	}
}

function validLimit(key: keyof Quotas, value: unknown): number {
	const ceiling = QUOTA_CEILINGS[key];
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > ceiling) {
		throw new QuotaInputError(`${key} goes from 0 to ${ceiling}.`);
	}
	return key === 'maxAiBudgetUsd' ? Math.round(value * 100) / 100 : Math.round(value);
}

/** The instance's default limits. */
export function defaultQuotas(db: Db | Tx): Quotas {
	const row = db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, SETTINGS_KEY))
		.get();
	const stored = (row?.value ?? {}) as Partial<Record<keyof Quotas, unknown>>;
	const quotas = { ...DEFAULT_QUOTAS };
	for (const key of Object.keys(quotas) as (keyof Quotas)[]) {
		const value = stored[key];
		if (typeof value === 'number' && Number.isFinite(value) && value >= 0) quotas[key] = value;
	}
	return quotas;
}

/** Changes some of the instance's default limits. */
export function setDefaultQuotas(db: Db, patch: Partial<Quotas>): Quotas {
	const next = { ...defaultQuotas(db) };
	for (const [key, value] of Object.entries(patch) as [keyof Quotas, unknown][]) {
		if (value !== undefined) next[key] = validLimit(key, value);
	}
	db.insert(instanceSettings)
		.values({ key: SETTINGS_KEY, value: next })
		.onConflictDoUpdate({ target: instanceSettings.key, set: { value: next } })
		.run();
	return next;
}

/** The account's own limits, without the defaults: null where it has none of its own. */
export function quotaOverrides(db: Db | Tx, userId: string): QuotaOverrides {
	const row = db
		.select({
			maxSources: userQuotas.maxSources,
			maxStorageMb: userQuotas.maxStorageMb,
			maxAiBudgetUsd: userQuotas.maxAiBudgetUsd
		})
		.from(userQuotas)
		.where(eq(userQuotas.userId, userId))
		.get();
	return row ?? { maxSources: null, maxStorageMb: null, maxAiBudgetUsd: null };
}

/** Sets or clears (null) some of an account's own limits. */
export function setQuotaOverrides(
	db: Db,
	userId: string,
	patch: Partial<QuotaOverrides>
): QuotaOverrides {
	const next = { ...quotaOverrides(db, userId) };
	for (const [key, value] of Object.entries(patch) as [keyof Quotas, unknown][]) {
		if (value !== undefined) next[key] = value === null ? null : validLimit(key, value);
	}
	db.insert(userQuotas)
		.values({ userId, ...next })
		.onConflictDoUpdate({ target: userQuotas.userId, set: next })
		.run();
	return next;
}

function isAdmin(db: Db | Tx, userId: string) {
	return (
		db.select({ role: users.role }).from(users).where(eq(users.id, userId)).get()?.role === 'admin'
	);
}

/**
 * The limits that apply to the account: its own where an admin set them, the instance's defaults
 * otherwise. Null for an admin, who has none.
 */
export function quotasOf(db: Db | Tx, userId: string): Quotas | null {
	if (isAdmin(db, userId)) return null;
	const own = quotaOverrides(db, userId);
	const defaults = defaultQuotas(db);
	return {
		maxSources: own.maxSources ?? defaults.maxSources,
		maxStorageMb: own.maxStorageMb ?? defaults.maxStorageMb,
		maxAiBudgetUsd: own.maxAiBudgetUsd ?? defaults.maxAiBudgetUsd
	};
}

export function sourceCount(db: Db | Tx, userId: string): number {
	return (
		db.select({ n: count() }).from(subscriptions).where(eq(subscriptions.userId, userId)).get()
			?.n ?? 0
	);
}

/**
 * Bytes of text Hotaru keeps only for the account: the items of sources nobody else follows,
 * its links included. Sources others follow too are shared, so they count for no one. Full
 * content is pruned after the retention period (retention.ts), so this shrinks on its own.
 */
export function storageBytes(db: Db | Tx, userId: string): number {
	const row = db.get<{ bytes: number | null }>(sql`
		select sum(
			length(coalesce(i.title, '')) + length(coalesce(i.excerpt, '')) +
			length(coalesce(i.content, '')) + length(coalesce(i.text, ''))
		) as bytes
		from subscriptions s
		join items i on i.source_id = s.source_id
		where s.user_id = ${userId}
			and not exists (
				select 1 from subscriptions o where o.source_id = s.source_id and o.user_id != ${userId}
			)
	`);
	return row?.bytes ?? 0;
}

const STORAGE_CACHE_MS = 10 * 60_000;
const storageCache = new Map<string, { at: number; bytes: number }>();

/**
 * storageBytes(), remembered for ten minutes: summing a large account's items takes a while, and
 * following or adding a link checks it each time.
 */
export function cachedStorageBytes(db: Db | Tx, userId: string, now = Date.now()): number {
	const hit = storageCache.get(userId);
	if (hit && now - hit.at < STORAGE_CACHE_MS) return hit.bytes;
	const bytes = storageBytes(db, userId);
	storageCache.set(userId, { at: now, bytes });
	return bytes;
}

export interface QuotaUsage {
	/** Null for an admin. */
	limits: Quotas | null;
	sources: number;
	storageBytes: number;
}

export function quotaUsage(db: Db, userId: string): QuotaUsage {
	return {
		limits: quotasOf(db, userId),
		sources: sourceCount(db, userId),
		storageBytes: cachedStorageBytes(db, userId)
	};
}

const MB = 1024 * 1024;

/**
 * Throws when the account may not follow one more source: it follows as many as it may, or
 * keeps as much text as it may. Sources it follows already are never touched.
 */
export function assertCanFollow(db: Db | Tx, userId: string) {
	const limits = quotasOf(db, userId);
	if (!limits) return;
	if (sourceCount(db, userId) >= limits.maxSources) {
		throw new QuotaError(
			'sources',
			limits.maxSources,
			`You follow ${limits.maxSources} sources, as many as your account may. Unfollow some first.`
		);
	}
	assertStorage(db, userId, limits);
}

/** Throws when the account keeps as much text as it may (adding a link, following a source). */
export function assertStorage(db: Db | Tx, userId: string, limits = quotasOf(db, userId)) {
	if (!limits) return;
	if (cachedStorageBytes(db, userId) >= limits.maxStorageMb * MB) {
		throw new QuotaError(
			'storage',
			limits.maxStorageMb,
			`Your account keeps ${limits.maxStorageMb} MB of text, as much as it may. Unfollow sources only you follow, or wait: full texts are removed after 90 days.`
		);
	}
}

/**
 * The account's AI budget can't go above its limit. Null: no limit, for admins and for accounts
 * that pay with their own OpenRouter key (SI-564).
 */
export function aiBudgetLimit(db: Db | Tx, userId: string): number | null {
	const ownKey = db
		.select({ userId: userModelKeys.userId })
		.from(userModelKeys)
		.where(eq(userModelKeys.userId, userId))
		.get();
	if (ownKey) return null;
	return quotasOf(db, userId)?.maxAiBudgetUsd ?? null;
}

/** Forgets cached usage, for tests and after an account is deleted. */
export function forgetQuotaUsage(userId?: string) {
	if (userId) storageCache.delete(userId);
	else storageCache.clear();
}

/** Accounts that are over a limit now, e.g. after an admin lowered one. For the admin screen. */
export function overQuota(usage: QuotaUsage): QuotaKind[] {
	const { limits } = usage;
	if (!limits) return [];
	const over: QuotaKind[] = [];
	if (usage.sources > limits.maxSources) over.push('sources');
	if (usage.storageBytes > limits.maxStorageMb * MB) over.push('storage');
	return over;
}
