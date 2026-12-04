import { and, desc, eq } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/client.ts';
import { apiTokens, users, type ApiTokenScope } from '../db/schema.ts';

export const API_TOKEN_PREFIX = 'hotaru_';

/** Don't write last_used_at more often than this per token. */
const LAST_USED_RESOLUTION_MS = 60_000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export interface CreateApiTokenInput {
	name: string;
	scope?: ApiTokenScope;
	expiresAt?: Date | null;
}

/** Creates a token for the user. The returned `token` is the only time it is readable. */
export function createApiToken(db: Db, userId: string, input: CreateApiTokenInput) {
	const token = API_TOKEN_PREFIX + randomBytes(32).toString('base64url');
	const record = db
		.insert(apiTokens)
		.values({
			userId,
			name: input.name.trim() || 'Token',
			prefix: token.slice(0, API_TOKEN_PREFIX.length + 6),
			hash: hashToken(token),
			scope: input.scope ?? 'read',
			expiresAt: input.expiresAt ?? null
		})
		.returning({
			id: apiTokens.id,
			name: apiTokens.name,
			prefix: apiTokens.prefix,
			scope: apiTokens.scope,
			expiresAt: apiTokens.expiresAt,
			createdAt: apiTokens.createdAt
		})
		.get();
	return { token, record };
}

export interface TokenIdentity {
	tokenId: string;
	userId: string;
	scope: ApiTokenScope;
}

/**
 * The owner of a token, or null when the token is unknown, expired, or its user is not active.
 */
export function verifyApiToken(db: Db, token: string, now = new Date()): TokenIdentity | null {
	if (!token.startsWith(API_TOKEN_PREFIX)) return null;
	const row = db
		.select({
			tokenId: apiTokens.id,
			userId: apiTokens.userId,
			scope: apiTokens.scope,
			expiresAt: apiTokens.expiresAt,
			lastUsedAt: apiTokens.lastUsedAt,
			status: users.status
		})
		.from(apiTokens)
		.innerJoin(users, eq(users.id, apiTokens.userId))
		.where(eq(apiTokens.hash, hashToken(token)))
		.get();
	if (!row || row.status !== 'active') return null;
	if (row.expiresAt && row.expiresAt <= now) return null;

	if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
		db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.tokenId)).run();
	}
	return { tokenId: row.tokenId, userId: row.userId, scope: row.scope };
}

export function listApiTokens(db: Db, userId: string) {
	return db
		.select({
			id: apiTokens.id,
			name: apiTokens.name,
			prefix: apiTokens.prefix,
			scope: apiTokens.scope,
			lastUsedAt: apiTokens.lastUsedAt,
			expiresAt: apiTokens.expiresAt,
			createdAt: apiTokens.createdAt
		})
		.from(apiTokens)
		.where(eq(apiTokens.userId, userId))
		.orderBy(desc(apiTokens.createdAt))
		.all();
}

/** Deletes the user's own token. Returns false if it doesn't exist or isn't theirs. */
export function revokeApiToken(db: Db, userId: string, tokenId: string): boolean {
	const result = db
		.delete(apiTokens)
		.where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId)))
		.run();
	return result.changes > 0;
}
