// Sending items on to Readwise Reader and MyMind (SI-562), which the n8n chain did after a
// Raindrop save: the user's connections (stored encrypted), their routing (what sends an item on,
// and which kinds of item), sending by hand, and the scheduler's round that sends what rules and
// the routing queued and tries failed sends again. docs/forwarding.md
import { and, desc, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { decryptSecret, encryptSecret, SecretError, secretKey } from '../crypto/secrets.ts';
import {
	FORWARD_KINDS,
	FORWARD_TRIGGERS,
	ITEM_FORMATS,
	READWISE_LOCATIONS,
	integrations,
	itemSaves,
	items,
	sources,
	type ForwardKind,
	type ForwardTrigger,
	type IntegrationSettings,
	type ItemFormat,
	type ReadwiseLocation,
	type SaveTrigger
} from '../db/schema.ts';
import { IntegrationError } from '../integrations/http.ts';
import {
	mymindSpaces,
	saveToMymind,
	type MymindApiOptions,
	type MymindKey,
	type MymindSpace
} from '../integrations/mymind-api.ts';
import {
	readwiseCheckToken,
	saveToReadwiseReader,
	type ReadwiseApiOptions
} from '../integrations/readwise-api.ts';
import {
	DEFAULT_ROUTING,
	itemFormat,
	MAX_LONG_READ_MINUTES,
	MIN_LONG_READ_MINUTES,
	routingOf
} from './forward-queue.ts';
import { htmlToText } from '../feeds/normalize.ts';
import { countWords } from './item-text.ts';
import { getItem } from './items.ts';
import { cleanTags, MAX_SAVE_ATTEMPTS } from './raindrop.ts';

export interface ForwardOptions {
	readwise?: ReadwiseApiOptions;
	mymind?: MymindApiOptions;
	/** The key for stored credentials. Default: derived from BETTER_AUTH_SECRET. */
	key?: Buffer;
	now?: () => Date;
}

/** The services' names, for messages. */
export const FORWARD_LABELS: Record<ForwardKind, string> = {
	readwise: 'Readwise Reader',
	mymind: 'MyMind'
};

/** Wait before the scheduler's next try, after the first, second… failed one (as Raindrop's). */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 12 * 3_600_000];
/** A send still "saving" this long after it started was cut off (a restart): tried again. */
const STALE_SAVING_MS = 5 * 60_000;
/** A routed item whose text isn't extracted yet waits this long between looks… */
const FORMAT_WAIT_MS = 5 * 60_000;
/** …for at most this long after it arrived. Then its format is judged from what there is. */
const FORMAT_WAIT_LIMIT_MS = 60 * 60_000;
/** MyMind's spaces are asked for at most this often per user. */
const SPACES_TTL_MS = 2 * 60_000;

const nowOf = (options: ForwardOptions) => options.now?.() ?? new Date();

const notConnected = (kind: ForwardKind) =>
	({
		ok: false,
		reason: 'not_connected',
		message: `Connect ${FORWARD_LABELS[kind]} in Settings first.`
	}) as const;

export type ForwardResult<T> =
	| ({ ok: true } & T)
	| { ok: false; reason: 'not_connected' | 'not_found' | 'no_link' | 'failed'; message: string };

// Connections ------------------------------------------------------------------------------------

const where = (userId: string, kind: ForwardKind) =>
	and(eq(integrations.userId, userId), eq(integrations.kind, kind));

/** The user's connection to Readwise Reader or MyMind with its routing. Null: not connected. */
export function forwardConnection(db: Db, userId: string, kind: ForwardKind) {
	const row = db
		.select({
			account: integrations.account,
			settings: integrations.settings,
			lastError: integrations.lastError,
			connectedAt: integrations.createdAt
		})
		.from(integrations)
		.where(where(userId, kind))
		.get();
	if (!row) return null;
	return {
		kind,
		account: row.account,
		...routingOf(kind, row.settings),
		tags: row.settings.tags ?? [],
		...(kind === 'readwise' ? { location: row.settings.location ?? ('new' as const) } : {}),
		...(kind === 'mymind' ? { spaceId: row.settings.spaceId ?? null } : {}),
		lastError: row.lastError,
		connectedAt: row.connectedAt
	};
}

export type ForwardConnection = NonNullable<ReturnType<typeof forwardConnection>>;

/** Which of the services the user has connected, for the save buttons. */
export function forwardConnected(db: Db, userId: string): Record<ForwardKind, boolean> {
	const kinds = new Set(
		db
			.select({ kind: integrations.kind })
			.from(integrations)
			.where(and(eq(integrations.userId, userId), inArray(integrations.kind, [...FORWARD_KINDS])))
			.all()
			.map((row) => row.kind)
	);
	return { readwise: kinds.has('readwise'), mymind: kinds.has('mymind') };
}

/** Stores checked credentials. Connecting again keeps the settings; failed sends go again. */
function storeConnection(
	db: Db,
	userId: string,
	kind: ForwardKind,
	plain: string,
	account: string | null,
	options: ForwardOptions
): ForwardConnection {
	const credentials = encryptSecret(plain, options.key ?? secretKey());
	const now = nowOf(options);
	db.transaction((tx) => {
		tx.insert(integrations)
			.values({
				userId,
				kind,
				credentials,
				account,
				settings: { sendOn: DEFAULT_ROUTING[kind].sendOn, formats: DEFAULT_ROUTING[kind].formats }
			})
			.onConflictDoUpdate({
				target: [integrations.userId, integrations.kind],
				set: { credentials, account, lastError: null, updatedAt: now }
			})
			.run();
		tx.update(itemSaves)
			.set({ nextAttemptAt: now, attempts: 0 })
			.where(
				and(eq(itemSaves.userId, userId), eq(itemSaves.kind, kind), eq(itemSaves.status, 'failed'))
			)
			.run();
	}, IMMEDIATE);
	spacesCache.delete(userId);
	return forwardConnection(db, userId, kind)!;
}

/**
 * Connects Readwise Reader with an access token (readwise.io/access_token). The token is checked
 * first; a wrong one throws IntegrationError "unauthorized" and keeps nothing.
 */
export async function connectReadwise(
	db: Db,
	userId: string,
	token: string,
	options: ForwardOptions = {}
): Promise<ForwardConnection> {
	const clean = token.trim();
	await readwiseCheckToken(clean, options.readwise);
	return storeConnection(db, userId, 'readwise', clean, null, options);
}

/** The secret of a MyMind access key: base64 of 128 or 256 bits. */
function validMymindSecret(secret: string): boolean {
	if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(secret)) return false;
	const bytes = Buffer.from(secret, 'base64').length;
	return bytes === 16 || bytes === 32;
}

/**
 * Connects MyMind with an access key (access.mymind.com/extensions): its id and secret. The key
 * is checked by listing the spaces; a wrong one throws IntegrationError "unauthorized" and keeps
 * nothing.
 */
export async function connectMymind(
	db: Db,
	userId: string,
	key: MymindKey,
	options: ForwardOptions = {}
): Promise<ForwardConnection> {
	const clean = { keyId: key.keyId.trim(), secret: key.secret.trim() };
	if (!clean.keyId || !validMymindSecret(clean.secret))
		throw new IntegrationError('unauthorized', 'That isn’t a MyMind access key’s secret.');
	await mymindSpaces(clean, options.mymind);
	return storeConnection(db, userId, 'mymind', JSON.stringify(clean), clean.keyId, options);
}

/**
 * Forgets the credentials. Items already sent keep their sent state; queued ones are marked
 * failed, since there's nothing left to send them with.
 */
export function disconnectForward(db: Db, userId: string, kind: ForwardKind): boolean {
	if (kind === 'mymind') spacesCache.delete(userId);
	return db.transaction((tx) => {
		const removed = tx.delete(integrations).where(where(userId, kind)).run().changes;
		const saves = and(eq(itemSaves.userId, userId), eq(itemSaves.kind, kind));
		tx.update(itemSaves)
			.set({ status: 'failed', error: notConnected(kind).message, nextAttemptAt: null })
			.where(and(saves, eq(itemSaves.status, 'saving')))
			.run();
		tx.update(itemSaves).set({ nextAttemptAt: null }).where(saves).run();
		return removed > 0;
	}, IMMEDIATE);
}

/** A change of a connection's routing and defaults. Each field is optional. */
export interface ForwardSettingsPatch {
	sendOn?: ForwardTrigger[];
	formats?: ItemFormat[];
	longReadMinutes?: number;
	tags?: string[];
	/** Readwise only. */
	location?: ReadwiseLocation;
	/** MyMind only. Null: no space. */
	spaceId?: string | null;
}

/** Known values, each once, in their list's order. */
const known = <T extends string>(list: readonly T[], values: readonly string[]) =>
	list.filter((value) => values.includes(value));

/** Changes the routing and defaults. Null when not connected. */
export function updateForwardSettings(
	db: Db,
	userId: string,
	kind: ForwardKind,
	patch: ForwardSettingsPatch
): ForwardConnection | null {
	const current = db
		.select({ settings: integrations.settings })
		.from(integrations)
		.where(where(userId, kind))
		.get();
	if (!current) return null;
	const settings: IntegrationSettings = { ...current.settings };
	if (patch.sendOn !== undefined) settings.sendOn = known(FORWARD_TRIGGERS, patch.sendOn);
	if (patch.formats !== undefined) settings.formats = known(ITEM_FORMATS, patch.formats);
	if (patch.longReadMinutes !== undefined && Number.isFinite(patch.longReadMinutes))
		settings.longReadMinutes = Math.min(
			MAX_LONG_READ_MINUTES,
			Math.max(MIN_LONG_READ_MINUTES, Math.round(patch.longReadMinutes))
		);
	if (patch.tags !== undefined) settings.tags = cleanTags(patch.tags);
	if (kind === 'readwise' && patch.location && READWISE_LOCATIONS.includes(patch.location))
		settings.location = patch.location;
	if (kind === 'mymind' && patch.spaceId !== undefined)
		settings.spaceId = patch.spaceId?.trim() || null;
	db.update(integrations).set({ settings }).where(where(userId, kind)).run();
	return forwardConnection(db, userId, kind);
}

type Credentials = { kind: 'readwise'; token: string } | { kind: 'mymind'; key: MymindKey };

/** The stored credentials. Undefined when not connected; throws SecretError when unreadable. */
function storedCredentials(
	db: Db,
	userId: string,
	kind: ForwardKind,
	options: ForwardOptions
): Credentials | undefined {
	const row = db
		.select({ credentials: integrations.credentials })
		.from(integrations)
		.where(where(userId, kind))
		.get();
	if (!row) return undefined;
	const plain = decryptSecret(row.credentials, options.key ?? secretKey());
	if (kind === 'readwise') return { kind, token: plain };
	try {
		const key = JSON.parse(plain) as MymindKey;
		if (typeof key.keyId === 'string' && typeof key.secret === 'string') return { kind, key };
	} catch {
		// Falls through.
	}
	throw new SecretError();
}

function setConnectionError(db: Db, userId: string, kind: ForwardKind, message: string | null) {
	db.update(integrations).set({ lastError: message }).where(where(userId, kind)).run();
}

// MyMind's spaces --------------------------------------------------------------------------------

const spacesCache = new Map<string, { at: number; spaces: Promise<MymindSpace[]> }>();

/** The user's MyMind spaces, to choose where items go. */
export async function mymindSpaceChoices(
	db: Db,
	userId: string,
	options: ForwardOptions = {}
): Promise<ForwardResult<{ spaces: MymindSpace[] }>> {
	let credentials: Credentials | undefined;
	try {
		credentials = storedCredentials(db, userId, 'mymind', options);
	} catch (error) {
		if (!(error instanceof SecretError)) throw error;
		setConnectionError(db, userId, 'mymind', error.message);
		return { ok: false, reason: 'failed', message: error.message };
	}
	if (credentials?.kind !== 'mymind') return notConnected('mymind');
	const now = nowOf(options).getTime();
	let cached = spacesCache.get(userId);
	if (!cached || now - cached.at > SPACES_TTL_MS) {
		const spaces = mymindSpaces(credentials.key, options.mymind);
		cached = { at: now, spaces };
		spacesCache.set(userId, cached);
		// A failure isn't kept: the next request asks again.
		spaces.catch(() => spacesCache.get(userId) === cached && spacesCache.delete(userId));
	}
	try {
		return { ok: true, spaces: await cached.spaces };
	} catch (error) {
		if (!(error instanceof IntegrationError)) throw error;
		if (error.kind === 'unauthorized') setConnectionError(db, userId, 'mymind', error.message);
		return { ok: false, reason: 'failed', message: error.message };
	}
}

// Sends ------------------------------------------------------------------------------------------

const saveColumns = {
	status: itemSaves.status,
	target: itemSaves.target,
	tags: itemSaves.tags,
	trigger: itemSaves.trigger,
	format: itemSaves.format,
	remoteId: itemSaves.remoteId,
	error: itemSaves.error,
	attempts: itemSaves.attempts,
	nextAttemptAt: itemSaves.nextAttemptAt,
	savedAt: itemSaves.savedAt,
	updatedAt: itemSaves.updatedAt
};

const saveWhere = (userId: string, itemId: string, kind: ForwardKind) =>
	and(eq(itemSaves.userId, userId), eq(itemSaves.itemId, itemId), eq(itemSaves.kind, kind));

/** Whether the item went to Readwise Reader or MyMind, and how. Null: never sent. */
export function forwardSave(db: Db, userId: string, itemId: string, kind: ForwardKind) {
	return (
		db
			.select(saveColumns)
			.from(itemSaves)
			.where(saveWhere(userId, itemId, kind))
			.get() ?? null
	);
}

export type ForwardSave = NonNullable<ReturnType<typeof forwardSave>>;

/** What to send with: tags besides the connection's, and where it goes. */
export interface SendInput {
	tags?: string[];
	/** Readwise: the location. Default: the connection's. */
	location?: ReadwiseLocation;
	/** MyMind: the space. Default: the connection's; null for none. */
	spaceId?: string | null;
}

interface Job {
	tags: string[];
	/** Readwise location or MyMind space id; null: the connection's default. */
	target: string | null;
	/** null: by hand. */
	trigger: SaveTrigger | null;
}

// Sends in progress, so a double click or a retry next to the user's own send sends once.
const pending = new Map<string, Promise<ForwardResult<{ save: ForwardSave }>>>();

/**
 * Sends an item to the user's Readwise Reader or MyMind now, whatever the routing says. The
 * outcome is stored on the item; a failure for a passing reason (network, rate limit, the
 * service's own error) is tried again by the scheduler, up to MAX_SAVE_ATTEMPTS tries.
 */
export function sendItem(
	db: Db,
	userId: string,
	itemId: string,
	kind: ForwardKind,
	input: SendInput = {},
	options: ForwardOptions = {}
): Promise<ForwardResult<{ save: ForwardSave }>> {
	const target =
		kind === 'readwise'
			? input.location && READWISE_LOCATIONS.includes(input.location)
				? input.location
				: null
			: input.spaceId === undefined
				? null
				: input.spaceId || '';
	return runSend(
		db,
		userId,
		itemId,
		kind,
		{ tags: cleanTags(input.tags ?? []), target, trigger: null },
		options,
		false
	);
}

function runSend(
	db: Db,
	userId: string,
	itemId: string,
	kind: ForwardKind,
	job: Job,
	options: ForwardOptions,
	retry: boolean
): Promise<ForwardResult<{ save: ForwardSave }>> {
	const key = `${userId}:${itemId}:${kind}`;
	const running = pending.get(key);
	if (running) return running;
	const promise = attemptSend(db, userId, itemId, kind, job, options, retry).finally(() =>
		pending.delete(key)
	);
	pending.set(key, promise);
	return promise;
}

async function attemptSend(
	db: Db,
	userId: string,
	itemId: string,
	kind: ForwardKind,
	job: Job,
	options: ForwardOptions,
	retry: boolean
): Promise<ForwardResult<{ save: ForwardSave }>> {
	const item = getItem(db, userId, itemId);
	if (!item) return { ok: false, reason: 'not_found', message: 'That item isn’t in your stream.' };
	if (!item.url) return { ok: false, reason: 'no_link', message: 'This item has no link to send.' };
	const connection = forwardConnection(db, userId, kind);
	if (!connection) return notConnected(kind);

	const previous = forwardSave(db, userId, itemId, kind);
	const started = nowOf(options);
	const attempts = retry ? (previous?.attempts ?? 0) + 1 : 1;
	const format = itemFormat(item, connection.longReadMinutes);
	const tags = cleanTags([...connection.tags, ...job.tags]);

	// Marked first, so a restart in the middle leaves a send the scheduler picks up again.
	const marking = {
		status: 'saving' as const,
		target: job.target,
		tags: job.tags,
		trigger: job.trigger,
		format,
		error: null,
		attempts,
		nextAttemptAt: new Date(started.getTime() + STALE_SAVING_MS),
		updatedAt: started
	};
	db.insert(itemSaves)
		.values({ userId, itemId, kind, ...marking })
		.onConflictDoUpdate({
			target: [itemSaves.userId, itemSaves.itemId, itemSaves.kind],
			set: marking
		})
		.run();

	const finish = (set: Partial<typeof itemSaves.$inferInsert>) => {
		db.update(itemSaves)
			.set({ ...set, updatedAt: nowOf(options) })
			.where(saveWhere(userId, itemId, kind))
			.run();
		return forwardSave(db, userId, itemId, kind)!;
	};

	try {
		const credentials = storedCredentials(db, userId, kind, options);
		if (!credentials) {
			finish({ status: 'failed', error: notConnected(kind).message, nextAttemptAt: null });
			return notConnected(kind);
		}
		let remoteId: string;
		if (credentials.kind === 'readwise') {
			const saved = await saveToReadwiseReader(
				credentials.token,
				{
					url: item.url,
					title: item.title,
					author: item.author,
					summary: item.summary ?? item.excerpt,
					imageUrl: item.imageUrl,
					publishedAt: item.undated ? null : item.publishedAt,
					category: format === 'video' ? 'video' : 'article',
					location: (job.target as ReadwiseLocation | null) ?? connection.location ?? 'new',
					tags
				},
				options.readwise
			);
			remoteId = saved.id;
		} else {
			// An empty target: sent by hand into no space, whatever the default.
			const spaceId = job.target === null ? (connection.spaceId ?? null) : job.target || null;
			const saved = await saveToMymind(
				credentials.key,
				{ url: item.url, title: item.title, tags, spaceId },
				{ now: options.now, ...options.mymind }
			);
			remoteId = saved.id;
		}
		const save = finish({
			status: 'saved',
			remoteId: remoteId || null,
			error: null,
			nextAttemptAt: null,
			savedAt: nowOf(options)
		});
		if (connection.lastError) setConnectionError(db, userId, kind, null);
		return { ok: true, save };
	} catch (error) {
		if (error instanceof SecretError) {
			setConnectionError(db, userId, kind, error.message);
			finish({ status: 'failed', error: error.message, nextAttemptAt: null });
			return { ok: false, reason: 'failed', message: error.message };
		}
		if (!(error instanceof IntegrationError)) {
			finish({ status: 'failed', error: 'Something went wrong.', nextAttemptAt: null });
			throw error;
		}
		if (error.kind === 'unauthorized') setConnectionError(db, userId, kind, error.message);
		const next = error.transient ? nextAttempt(attempts, error, nowOf(options)) : null;
		const message = next ? `${error.message} Hotaru tries again on its own.` : error.message;
		finish({ status: 'failed', error: message, nextAttemptAt: next });
		return { ok: false, reason: 'failed', message };
	}
}

/** When to try again after `attempts` failed tries. Null: no more automatic tries. */
function nextAttempt(attempts: number, error: IntegrationError, now: Date): Date | null {
	if (attempts >= MAX_SAVE_ATTEMPTS) return null;
	const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1] ?? 0;
	return new Date(now.getTime() + Math.max(delay, error.retryAfterMs ?? 0));
}

// The scheduler's round --------------------------------------------------------------------------

/**
 * Whether a send the routing queued goes out: `send` with the item's format, `wait` while its
 * text isn't extracted yet (for at most an hour after it arrived), or `skip` when the routing
 * doesn't send it (any more).
 */
function routeDecision(
	db: Db,
	itemId: string,
	trigger: ForwardTrigger,
	connection: ForwardConnection,
	now: Date
): { decision: 'send'; format: ItemFormat } | { decision: 'wait' | 'skip' } {
	if (!connection.sendOn.includes(trigger)) return { decision: 'skip' };
	const item = db
		.select({
			sourceType: sources.type,
			videoKind: items.videoKind,
			wordCount: items.wordCount,
			textExtractedAt: items.textExtractedAt,
			content: items.content,
			excerpt: items.excerpt,
			createdAt: items.createdAt
		})
		.from(items)
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.where(eq(items.id, itemId))
		.get();
	if (!item) return { decision: 'skip' };
	const video = item.sourceType === 'youtube' || item.videoKind !== null;
	const waited = now.getTime() - item.createdAt.getTime();
	if (!video && !item.textExtractedAt && waited < FORMAT_WAIT_LIMIT_MS) return { decision: 'wait' };
	// Not extracted after the wait (the stage is off, or failed): the feed's own text decides.
	const wordCount = item.wordCount ?? countWords(htmlToText(item.content ?? item.excerpt ?? ''));
	const format = itemFormat({ ...item, wordCount }, connection.longReadMinutes);
	return connection.formats.includes(format) ? { decision: 'send', format } : { decision: 'skip' };
}

/**
 * Sends what's due: what rules and the routing queued, failed sends whose retry time has come,
 * and sends cut off by a restart. Run by the scheduler every tick, one after another. Returns how
 * many went out and how many failed.
 */
export async function retryForwards(
	db: Db,
	options: ForwardOptions & { limit?: number } = {}
): Promise<{ saved: number; failed: number; skipped: number }> {
	const now = nowOf(options);
	const due = db
		.select({
			userId: itemSaves.userId,
			itemId: itemSaves.itemId,
			kind: itemSaves.kind,
			status: itemSaves.status,
			target: itemSaves.target,
			tags: itemSaves.tags,
			trigger: itemSaves.trigger,
			format: itemSaves.format
		})
		.from(itemSaves)
		.where(
			and(
				inArray(itemSaves.kind, [...FORWARD_KINDS]),
				isNotNull(itemSaves.nextAttemptAt),
				lte(itemSaves.nextAttemptAt, now)
			)
		)
		.orderBy(itemSaves.nextAttemptAt)
		.limit(options.limit ?? 20)
		.all();

	let saved = 0;
	let failed = 0;
	let skipped = 0;
	for (const row of due) {
		const kind = row.kind as ForwardKind;
		const here = saveWhere(row.userId, row.itemId, kind);
		const connection = forwardConnection(db, row.userId, kind);
		if (!connection) {
			db.update(itemSaves)
				.set({ status: 'failed', error: notConnected(kind).message, nextAttemptAt: null })
				.where(here)
				.run();
			failed++;
			continue;
		}
		// Queued by the routing and not judged yet: decide now.
		const routed = row.trigger === 'star' || row.trigger === 'raindrop';
		if (routed && row.status === 'saving' && !row.format) {
			const route = routeDecision(db, row.itemId, row.trigger as ForwardTrigger, connection, now);
			if (route.decision === 'wait') {
				db.update(itemSaves)
					.set({ nextAttemptAt: new Date(now.getTime() + FORMAT_WAIT_MS) })
					.where(here)
					.run();
				continue;
			}
			if (route.decision === 'skip') {
				db.delete(itemSaves).where(here).run();
				skipped++;
				continue;
			}
		}
		const result = await runSend(
			db,
			row.userId,
			row.itemId,
			kind,
			{ tags: row.tags, target: row.target, trigger: row.trigger },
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
					.set({ nextAttemptAt: null, status: 'failed', error: result.message })
					.where(here)
					.run();
			}
		}
	}
	return { saved, failed, skipped };
}

/** The user's latest sends to the service, newest first, with the items' titles: for settings. */
export function recentForwards(db: Db, userId: string, kind: ForwardKind, limit = 20) {
	return db
		.select({
			itemId: itemSaves.itemId,
			title: items.title,
			url: items.url,
			...saveColumns
		})
		.from(itemSaves)
		.innerJoin(items, eq(items.id, itemSaves.itemId))
		.where(and(eq(itemSaves.userId, userId), eq(itemSaves.kind, kind)))
		.orderBy(desc(itemSaves.updatedAt))
		.limit(limit)
		.all();
}
