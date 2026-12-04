// A user's own OpenRouter key (SI-564, "bring your own key"). Set, it pays for every paid call made
// for the user: pipeline stages, check claims, recipes, topics and the agent chat. Stored
// encrypted (crypto/secrets.ts), checked with OpenRouter before it's saved, and never sent back
// to a client: the API shows only its last four characters. Only admins may use the instance's
// key (SI-578): without a key of their own, a user's AI features are off. docs/costs.md#your-own-key
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { userModelKeys, users } from '../db/schema.ts';
import { decryptSecret, encryptSecret, SecretError } from '../crypto/secrets.ts';
import { OpenRouterError, openRouterKeyUsage } from '../ai/openrouter.ts';

export type ModelKeyErrorKind = 'invalid' | 'rejected' | 'unavailable' | 'unreadable';

export class ModelKeyError extends Error {
	readonly kind: ModelKeyErrorKind;
	constructor(kind: ModelKeyErrorKind, message: string) {
		super(message);
		this.name = 'ModelKeyError';
		this.kind = kind;
	}
}

export interface ModelKeyStatus {
	/** Whether the user's calls go out with their own key. */
	set: boolean;
	/** The key's last four characters. */
	hint: string | null;
	updatedAt: Date | null;
	/** OpenRouter refused the key on a call, or it can't be read any more. */
	error: string | null;
}

export function modelKeyStatus(db: Db, userId: string): ModelKeyStatus {
	const row = db
		.select({
			hint: userModelKeys.hint,
			updatedAt: userModelKeys.updatedAt,
			lastError: userModelKeys.lastError
		})
		.from(userModelKeys)
		.where(eq(userModelKeys.userId, userId))
		.get();
	return row
		? { set: true, hint: row.hint, updatedAt: row.updatedAt, error: row.lastError }
		: { set: false, hint: null, updatedAt: null, error: null };
}

/** Whether the user has a key of their own. Cheap: no decryption. */
export function hasModelKey(db: Db, userId: string): boolean {
	return !!db
		.select({ userId: userModelKeys.userId })
		.from(userModelKeys)
		.where(eq(userModelKeys.userId, userId))
		.get();
}

/**
 * Which key pays for a user's AI calls (SI-578): their own, the instance's (admins only), or
 * none, and then every AI feature is off for them. An unknown user is no admin.
 */
export type AiAccess = 'own' | 'instance' | 'none';

export function aiAccess(db: Db, userId: string): AiAccess {
	if (hasModelKey(db, userId)) return 'own';
	const role = db.select({ role: users.role }).from(users).where(eq(users.id, userId)).get()?.role;
	return role === 'admin' ? 'instance' : 'none';
}

/** Whether the user may make AI calls at all: an admin, or someone with their own key. */
export const canUseAi = (db: Db, userId: string): boolean => aiAccess(db, userId) !== 'none';

/** What the API and the app say when a user's AI is off for want of a key (SI-578). */
export const NO_MODEL_KEY_MESSAGE =
	'AI features are off until you add your own OpenRouter key under Settings → Costs.';

/**
 * A call was refused because none of the users it was for may use AI: they aren't admins and
 * have no key of their own (SI-578). Nothing was sent to OpenRouter.
 */
export class NoModelKeyError extends Error {
	constructor() {
		super(NO_MODEL_KEY_MESSAGE);
		this.name = 'NoModelKeyError';
	}
}

/** Every user with a key of their own. */
export function usersWithModelKeys(db: Db): string[] {
	return db
		.select({ userId: userModelKeys.userId })
		.from(userModelKeys)
		.all()
		.map((row) => row.userId);
}

/**
 * The user's own key, in plain text, for a call: null when they have none. Throws ModelKeyError
 * when it can't be decrypted (the server secret changed), so a call never falls back to the
 * instance's key for someone who set their own.
 */
export function userModelKey(db: Db, userId: string): string | null {
	const row = db
		.select({ credentials: userModelKeys.credentials })
		.from(userModelKeys)
		.where(eq(userModelKeys.userId, userId))
		.get();
	if (!row) return null;
	try {
		return decryptSecret(row.credentials);
	} catch (error) {
		if (!(error instanceof SecretError)) throw error;
		const message = 'Your OpenRouter key can’t be read any more. Set it again.';
		markModelKeyError(db, userId, message);
		throw new ModelKeyError('unreadable', message);
	}
}

export interface SetModelKeyOptions {
	/** Another OpenRouter, such as the tests' fake. Default OPENROUTER_BASE_URL. */
	baseUrl?: string;
	fetch?: typeof fetch;
}

/**
 * Checks the key with OpenRouter (GET /api/v1/key) and stores it encrypted. Replaces a key set
 * before. Throws ModelKeyError: `invalid` (not a key), `rejected` (OpenRouter refused it),
 * `unavailable` (OpenRouter couldn't be asked).
 */
export async function setModelKey(
	db: Db,
	userId: string,
	key: string,
	options: SetModelKeyOptions = {}
): Promise<ModelKeyStatus> {
	const apiKey = key.trim();
	if (apiKey.length < 20 || apiKey.length > 500 || /\s/.test(apiKey))
		throw new ModelKeyError('invalid', 'That doesn’t look like an OpenRouter API key.');
	try {
		await openRouterKeyUsage({
			apiKey,
			baseUrl: options.baseUrl ?? process.env.OPENROUTER_BASE_URL,
			fetch: options.fetch
		});
	} catch (error) {
		if (error instanceof OpenRouterError && (error.status === 401 || error.status === 403))
			throw new ModelKeyError('rejected', 'OpenRouter doesn’t accept this key.');
		// Never the error itself: it could carry the key in a URL or a message.
		throw new ModelKeyError('unavailable', 'OpenRouter couldn’t be reached. Try again.');
	}
	const values = {
		credentials: encryptSecret(apiKey),
		hint: apiKey.slice(-4),
		lastError: null,
		// When this key was set: a refusal from before it doesn't count (SI-576).
		updatedAt: new Date()
	};
	db.insert(userModelKeys)
		.values({ userId, ...values })
		.onConflictDoUpdate({ target: userModelKeys.userId, set: values })
		.run();
	return modelKeyStatus(db, userId);
}

/**
 * Removes the user's key: an admin's calls use the instance's key and budget again; anyone else's
 * AI features are off until they set one (SI-578).
 */
export function deleteModelKey(db: Db, userId: string): void {
	db.delete(userModelKeys).where(eq(userModelKeys.userId, userId)).run();
}

/** The HTTP statuses with which OpenRouter refuses a key (SI-576): not valid, or out of credit. */
export type RefusedKeyStatus = 401 | 402;

/** What Settings → Costs and the chat say about a key OpenRouter refused (SI-576). */
export function refusedKeyMessage(status: RefusedKeyStatus): string {
	return status === 402
		? 'Your OpenRouter key has run out of credit. Add credit to it on openrouter.ai.'
		: 'OpenRouter refused your key: it was revoked or isn’t valid any more.';
}

// Only the note changes: `updatedAt` stays when the key was set.
const keepUpdatedAt = { updatedAt: sql`${userModelKeys.updatedAt}` };

/** Notes that OpenRouter refused the key, so Settings → Costs and the chat can say so. */
export function markModelKeyError(db: Db, userId: string, message: string): void {
	db.update(userModelKeys)
		.set({ lastError: message, ...keepUpdatedAt })
		.where(eq(userModelKeys.userId, userId))
		.run();
}

/** A call went through with the key: whatever was noted against it is over (SI-576). */
export function clearModelKeyError(db: Db, userId: string): void {
	db.update(userModelKeys)
		.set({ lastError: null, ...keepUpdatedAt })
		.where(and(eq(userModelKeys.userId, userId), isNotNull(userModelKeys.lastError)))
		.run();
}
