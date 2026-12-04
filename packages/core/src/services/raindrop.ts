// Saving items to Raindrop.io (SI-531): the user's connection (a token, stored encrypted), the
// collections and tags to choose from, the save itself, and retries of saves that failed for a
// passing reason. Without n8n in between.
import { and, eq, isNotNull, lte } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { decryptSecret, encryptSecret, SecretError, secretKey } from '../crypto/secrets.ts';
import {
	integrations,
	itemSaves,
	type IntegrationSettings,
	type SaveStatus
} from '../db/schema.ts';
import {
	createRaindrop,
	raindropCollections,
	RaindropError,
	raindropTags,
	raindropUser,
	updateRaindrop,
	UNSORTED_COLLECTION_ID,
	type RaindropApiOptions,
	type RaindropBookmark,
	type RaindropType,
	type RaindropCollection,
	type RaindropTag
} from '../integrations/raindrop-api.ts';
import { queueForwards } from './forward-queue.ts';
import { getItem } from './items.ts';

export interface RaindropOptions {
	api?: RaindropApiOptions;
	/** The key for stored tokens. Default: derived from BETTER_AUTH_SECRET. */
	key?: Buffer;
	now?: () => Date;
}

/** Most tags on one save, and longest tag. Raindrop has no documented limit; these keep it sane. */
export const MAX_SAVE_TAGS = 30;
export const MAX_SAVE_TAG_LENGTH = 100;

/** Tries of one save, the user's own included. The scheduler makes the others. */
export const MAX_SAVE_ATTEMPTS = 6;
/** Wait before the scheduler's next try, after the first, second… failed one. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 12 * 3_600_000];
/** A save still "saving" this long after it started was cut off (a restart): tried again. */
const STALE_SAVING_MS = 5 * 60_000;
/** Collections and tags are asked of Raindrop at most this often per user. */
const CHOICES_TTL_MS = 2 * 60_000;

const nowOf = (options: RaindropOptions) => options.now?.() ?? new Date();

// Connection -------------------------------------------------------------------------------------

/** The user's Raindrop connection, without the token. Null when not connected. */
export function raindropConnection(db: Db, userId: string) {
	const row = db
		.select({
			account: integrations.account,
			settings: integrations.settings,
			lastError: integrations.lastError,
			connectedAt: integrations.createdAt
		})
		.from(integrations)
		.where(and(eq(integrations.userId, userId), eq(integrations.kind, 'raindrop')))
		.get();
	if (!row) return null;
	return {
		account: row.account,
		defaultCollectionId: row.settings.defaultCollectionId ?? UNSORTED_COLLECTION_ID,
		askOnSave: row.settings.askOnSave ?? true,
		lastError: row.lastError,
		connectedAt: row.connectedAt
	};
}

export type RaindropConnection = NonNullable<ReturnType<typeof raindropConnection>>;

/**
 * Connects the user's Raindrop account with a token (a test token from Raindrop's app settings).
 * The token is checked with Raindrop first; a wrong one throws RaindropError "unauthorized" and
 * keeps nothing. Connecting again replaces the token and keeps the settings. Saves that failed
 * for the old token are tried again.
 */
export async function connectRaindrop(
	db: Db,
	userId: string,
	token: string,
	options: RaindropOptions = {}
): Promise<RaindropConnection> {
	const clean = token.trim();
	const user = await raindropUser(clean, options.api);
	const credentials = encryptSecret(clean, options.key ?? secretKey());
	const now = nowOf(options);
	db.transaction((tx) => {
		tx.insert(integrations)
			.values({ userId, kind: 'raindrop', credentials, account: user.name })
			.onConflictDoUpdate({
				target: [integrations.userId, integrations.kind],
				set: { credentials, account: user.name, lastError: null, updatedAt: now }
			})
			.run();
		tx.update(itemSaves)
			.set({ nextAttemptAt: now, attempts: 0 })
			.where(
				and(
					eq(itemSaves.userId, userId),
					eq(itemSaves.kind, 'raindrop'),
					eq(itemSaves.status, 'failed')
				)
			)
			.run();
	}, IMMEDIATE);
	choicesCache.delete(userId);
	return raindropConnection(db, userId)!;
}

/** Forgets the token. Items already saved keep their saved state. */
export function disconnectRaindrop(db: Db, userId: string): boolean {
	choicesCache.delete(userId);
	const removed = db
		.delete(integrations)
		.where(and(eq(integrations.userId, userId), eq(integrations.kind, 'raindrop')))
		.run().changes;
	// Nothing left to retry them with.
	db.update(itemSaves)
		.set({ nextAttemptAt: null })
		.where(and(eq(itemSaves.userId, userId), eq(itemSaves.kind, 'raindrop')))
		.run();
	return removed > 0;
}

/** Changes where saves go by default and whether the save button asks first. */
export function updateRaindropSettings(
	db: Db,
	userId: string,
	patch: IntegrationSettings
): RaindropConnection | null {
	const current = db
		.select({ settings: integrations.settings })
		.from(integrations)
		.where(and(eq(integrations.userId, userId), eq(integrations.kind, 'raindrop')))
		.get();
	if (!current) return null;
	const settings: IntegrationSettings = { ...current.settings };
	if (patch.defaultCollectionId !== undefined)
		settings.defaultCollectionId = patch.defaultCollectionId;
	if (patch.askOnSave !== undefined) settings.askOnSave = patch.askOnSave;
	db.update(integrations)
		.set({ settings })
		.where(and(eq(integrations.userId, userId), eq(integrations.kind, 'raindrop')))
		.run();
	return raindropConnection(db, userId);
}

/** The stored token. Undefined when not connected; throws SecretError when it can't be read. */
function storedToken(db: Db, userId: string, options: RaindropOptions): string | undefined {
	const row = db
		.select({ credentials: integrations.credentials })
		.from(integrations)
		.where(and(eq(integrations.userId, userId), eq(integrations.kind, 'raindrop')))
		.get();
	return row && decryptSecret(row.credentials, options.key ?? secretKey());
}

function setConnectionError(db: Db, userId: string, message: string | null) {
	db.update(integrations)
		.set({ lastError: message })
		.where(and(eq(integrations.userId, userId), eq(integrations.kind, 'raindrop')))
		.run();
}

// Collections and tags ---------------------------------------------------------------------------

export interface RaindropChoices {
	collections: RaindropCollection[];
	tags: RaindropTag[];
}

// Per user, for as long as CHOICES_TTL_MS: the save dialog opens often.
const choicesCache = new Map<string, { at: number; choices: Promise<RaindropChoices> }>();

export type RaindropResult<T> =
	| ({ ok: true } & T)
	| { ok: false; reason: 'not_connected' | 'not_found' | 'no_link' | 'failed'; message: string };

const notConnected = {
	ok: false,
	reason: 'not_connected',
	message: 'Connect Raindrop in Settings first.'
} as const;

/** The collections (nested ones with their parent) and tags to choose from when saving. */
export async function raindropChoices(
	db: Db,
	userId: string,
	options: RaindropOptions = {}
): Promise<RaindropResult<RaindropChoices>> {
	let token: string | undefined;
	try {
		token = storedToken(db, userId, options);
	} catch (error) {
		if (!(error instanceof SecretError)) throw error;
		setConnectionError(db, userId, error.message);
		return { ok: false, reason: 'failed', message: error.message };
	}
	if (!token) return notConnected;

	const now = nowOf(options).getTime();
	let cached = choicesCache.get(userId);
	if (!cached || now - cached.at > CHOICES_TTL_MS) {
		const choices = Promise.all([
			raindropCollections(token, options.api),
			raindropTags(token, options.api)
		]).then(([collections, tags]) => ({ collections, tags }));
		cached = { at: now, choices };
		choicesCache.set(userId, cached);
		// A failure isn't kept: the next request asks again.
		choices.catch(() => choicesCache.get(userId) === cached && choicesCache.delete(userId));
	}
	try {
		return { ok: true, ...(await cached.choices) };
	} catch (error) {
		if (!(error instanceof RaindropError)) throw error;
		if (error.kind === 'unauthorized') setConnectionError(db, userId, error.message);
		return { ok: false, reason: 'failed', message: error.message };
	}
}

// Saving -----------------------------------------------------------------------------------------

export interface SaveInput {
	/** Default: the connection's default collection. */
	collectionId?: number;
	tags?: string[];
}

/** Trimmed, without empty ones and case-insensitive duplicates, at most MAX_SAVE_TAGS. */
export function cleanTags(tags: string[]): string[] {
	const seen = new Set<string>();
	const clean: string[] = [];
	for (const raw of tags) {
		const tag = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_SAVE_TAG_LENGTH);
		if (!tag || seen.has(tag.toLowerCase())) continue;
		seen.add(tag.toLowerCase());
		clean.push(tag);
	}
	return clean.slice(0, MAX_SAVE_TAGS);
}

const saveColumns = {
	status: itemSaves.status,
	collectionId: itemSaves.collectionId,
	tags: itemSaves.tags,
	remoteId: itemSaves.remoteId,
	error: itemSaves.error,
	attempts: itemSaves.attempts,
	nextAttemptAt: itemSaves.nextAttemptAt,
	savedAt: itemSaves.savedAt,
	updatedAt: itemSaves.updatedAt
};

/** Where the user saved an item to Raindrop, and whether it got there. Null: never saved. */
export function raindropSave(db: Db, userId: string, itemId: string) {
	return (
		db
			.select(saveColumns)
			.from(itemSaves)
			.where(
				and(
					eq(itemSaves.userId, userId),
					eq(itemSaves.itemId, itemId),
					eq(itemSaves.kind, 'raindrop')
				)
			)
			.get() ?? null
	);
}

export type RaindropSave = NonNullable<ReturnType<typeof raindropSave>>;

// Saves in progress, so a double click or a retry next to the user's own save sends one request.
const pending = new Map<string, Promise<RaindropResult<{ save: RaindropSave }>>>();

/**
 * What Raindrop shows the item as: a video for YouTube, an article when Hotaru has the article's
 * own text (extracted from the page, or the full article loaded), otherwise a link. From what
 * Hotaru knows, so Raindrop needn't fetch the page to guess.
 */
export function raindropType(item: {
	sourceType: string;
	videoKind: string | null;
	textSource: string | null;
	contentExtractedAt: Date | null;
}): RaindropType {
	if (item.sourceType === 'youtube' || item.videoKind) return 'video';
	if (item.textSource === 'article' || item.contentExtractedAt) return 'article';
	return 'link';
}

/**
 * Saves an item to the user's Raindrop: title, link, excerpt, image and tags, into a collection.
 * Saving it again updates the bookmark (collection, tags). The outcome is stored on the item:
 * a failure for a passing reason (network, rate limit, Raindrop's own error) is retried by the
 * scheduler (retryRaindropSaves), up to MAX_SAVE_ATTEMPTS tries.
 */
export function saveToRaindrop(
	db: Db,
	userId: string,
	itemId: string,
	input: SaveInput = {},
	options: RaindropOptions = {}
): Promise<RaindropResult<{ save: RaindropSave }>> {
	return runSave(db, userId, itemId, input, options, false);
}

function runSave(
	db: Db,
	userId: string,
	itemId: string,
	input: SaveInput,
	options: RaindropOptions,
	retry: boolean
): Promise<RaindropResult<{ save: RaindropSave }>> {
	const key = `${userId}:${itemId}`;
	const running = pending.get(key);
	if (running) return running;
	const job = attemptSave(db, userId, itemId, input, options, retry).finally(() =>
		pending.delete(key)
	);
	pending.set(key, job);
	return job;
}

async function attemptSave(
	db: Db,
	userId: string,
	itemId: string,
	input: SaveInput,
	options: RaindropOptions,
	retry: boolean
): Promise<RaindropResult<{ save: RaindropSave }>> {
	const item = getItem(db, userId, itemId);
	if (!item) return { ok: false, reason: 'not_found', message: 'That item isn’t in your stream.' };
	if (!item.url) {
		return { ok: false, reason: 'no_link', message: 'This item has no link to save.' };
	}
	const connection = raindropConnection(db, userId);
	if (!connection) return notConnected;

	const previous = raindropSave(db, userId, itemId);
	const collectionId = input.collectionId ?? connection.defaultCollectionId;
	const tags = cleanTags(input.tags ?? []);
	const started = nowOf(options);
	const attempts = retry ? (previous?.attempts ?? 0) + 1 : 1;
	const where = and(
		eq(itemSaves.userId, userId),
		eq(itemSaves.itemId, itemId),
		eq(itemSaves.kind, 'raindrop')
	);

	// Marked first, so a restart in the middle leaves a save the scheduler picks up again.
	const marking = {
		status: 'saving' as const,
		collectionId,
		tags,
		error: null,
		attempts,
		nextAttemptAt: new Date(started.getTime() + STALE_SAVING_MS),
		updatedAt: started
	};
	db.insert(itemSaves)
		.values({ userId, itemId, kind: 'raindrop', ...marking })
		.onConflictDoUpdate({
			target: [itemSaves.userId, itemSaves.itemId, itemSaves.kind],
			set: marking
		})
		.run();

	const finish = (set: Partial<typeof itemSaves.$inferInsert>) => {
		db.update(itemSaves)
			.set({ ...set, updatedAt: nowOf(options) })
			.where(where)
			.run();
		return raindropSave(db, userId, itemId)!;
	};

	const bookmark: RaindropBookmark = {
		link: item.url,
		title: item.title,
		type: raindropType(item),
		excerpt: item.excerpt,
		// The original image: Hotaru's own cache is behind its login.
		cover: item.imageUrl,
		tags,
		collectionId
	};

	try {
		const token = storedToken(db, userId, options);
		if (!token) {
			finish({ status: 'failed', error: notConnected.message, nextAttemptAt: null });
			return notConnected;
		}
		let remoteId: string;
		try {
			remoteId = previous?.remoteId
				? await updateRaindrop(token, previous.remoteId, bookmark, options.api)
				: await createRaindrop(token, bookmark, options.api);
		} catch (error) {
			// Deleted in Raindrop since: save it anew.
			if (!(error instanceof RaindropError && error.kind === 'not_found' && previous?.remoteId))
				throw error;
			remoteId = await createRaindrop(token, bookmark, options.api);
		}
		const save = finish({
			status: 'saved',
			remoteId,
			error: null,
			nextAttemptAt: null,
			savedAt: nowOf(options)
		});
		if (connection.lastError) setConnectionError(db, userId, null);
		// Saved for the first time: on to Readwise Reader and MyMind, as the routing says (SI-562).
		if (previous?.status !== 'saved')
			queueForwards(db, userId, [itemId], 'raindrop', nowOf(options));
		return { ok: true, save };
	} catch (error) {
		if (error instanceof SecretError) {
			setConnectionError(db, userId, error.message);
			finish({ status: 'failed', error: error.message, nextAttemptAt: null });
			return { ok: false, reason: 'failed', message: error.message };
		}
		if (!(error instanceof RaindropError)) {
			finish({ status: 'failed', error: 'Something went wrong.', nextAttemptAt: null });
			throw error;
		}
		if (error.kind === 'unauthorized') setConnectionError(db, userId, error.message);
		const next = error.transient ? nextAttempt(attempts, error, nowOf(options)) : null;
		const message = next ? `${error.message} Hotaru tries again on its own.` : error.message;
		finish({ status: 'failed', error: message, nextAttemptAt: next });
		return { ok: false, reason: 'failed', message };
	}
}

/** When to try again after `attempts` failed tries. Null: no more automatic tries. */
function nextAttempt(attempts: number, error: RaindropError, now: Date): Date | null {
	if (attempts >= MAX_SAVE_ATTEMPTS) return null;
	const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1] ?? 0;
	return new Date(now.getTime() + Math.max(delay, error.retryAfterMs ?? 0));
}

/**
 * Tries the due saves again: the failed ones whose retry time has come, and those cut off while
 * saving. Run by the scheduler every tick. Returns how many got saved and how many failed.
 */
export async function retryRaindropSaves(
	db: Db,
	options: RaindropOptions & { limit?: number } = {}
): Promise<{ saved: number; failed: number }> {
	const due = db
		.select({
			userId: itemSaves.userId,
			itemId: itemSaves.itemId,
			collectionId: itemSaves.collectionId,
			tags: itemSaves.tags
		})
		.from(itemSaves)
		.where(
			and(
				eq(itemSaves.kind, 'raindrop'),
				isNotNull(itemSaves.nextAttemptAt),
				lte(itemSaves.nextAttemptAt, nowOf(options))
			)
		)
		.orderBy(itemSaves.nextAttemptAt)
		.limit(options.limit ?? 20)
		.all();

	let saved = 0;
	let failed = 0;
	// One after the other: Raindrop allows 120 requests a minute per user.
	for (const row of due) {
		const result = await runSave(
			db,
			row.userId,
			row.itemId,
			{ collectionId: row.collectionId ?? undefined, tags: row.tags },
			options,
			true
		);
		if (result.ok) {
			saved++;
		} else {
			failed++;
			// Not connected, or the item is gone: nothing a later try could change.
			if (result.reason !== 'failed') {
				db.update(itemSaves)
					.set({ nextAttemptAt: null, status: 'failed' as SaveStatus, error: result.message })
					.where(
						and(
							eq(itemSaves.userId, row.userId),
							eq(itemSaves.itemId, row.itemId),
							eq(itemSaves.kind, 'raindrop')
						)
					)
					.run();
			}
		}
	}
	return { saved, failed };
}
