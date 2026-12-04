import { and, eq } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/client.ts';
import { feedTokens, users, type FeedKind } from '../db/schema.ts';

/** Feed tokens look different from API tokens, so neither can be mistaken for the other. */
export const FEED_TOKEN_PREFIX = 'hotaru_feed_';

/** Don't write last_used_at more often than this per token. Feed readers poll often. */
const LAST_USED_RESOLUTION_MS = 60_000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

const publicColumns = {
	id: feedTokens.id,
	kind: feedTokens.kind,
	prefix: feedTokens.prefix,
	lastUsedAt: feedTokens.lastUsedAt,
	createdAt: feedTokens.createdAt
};

/**
 * Creates the secret for one of the user's feeds, replacing the previous one: the old URL stops
 * working at once. The returned `token` is the only time it is readable.
 */
export function rotateFeedToken(db: Db, userId: string, kind: FeedKind) {
	const token = FEED_TOKEN_PREFIX + randomBytes(32).toString('base64url');
	const values = {
		userId,
		kind,
		prefix: token.slice(0, FEED_TOKEN_PREFIX.length + 6),
		hash: hashToken(token),
		lastUsedAt: null,
		createdAt: new Date()
	};
	const record = db
		.insert(feedTokens)
		.values(values)
		.onConflictDoUpdate({
			target: [feedTokens.userId, feedTokens.kind],
			set: {
				prefix: values.prefix,
				hash: values.hash,
				lastUsedAt: null,
				createdAt: values.createdAt
			}
		})
		.returning(publicColumns)
		.get();
	return { token, record };
}

/** The current secret of one of the user's feeds (without the token), or null when it is off. */
export function feedToken(db: Db, userId: string, kind: FeedKind) {
	return (
		db
			.select(publicColumns)
			.from(feedTokens)
			.where(and(eq(feedTokens.userId, userId), eq(feedTokens.kind, kind)))
			.get() ?? null
	);
}

/** Turns one of the user's feeds off. Returns false if it was already off. */
export function revokeFeedToken(db: Db, userId: string, kind: FeedKind): boolean {
	return (
		db
			.delete(feedTokens)
			.where(and(eq(feedTokens.userId, userId), eq(feedTokens.kind, kind)))
			.run().changes > 0
	);
}

/**
 * The owner of a feed token, or null when the token is unknown, belongs to another kind of
 * feed, or its user is not active.
 */
export function verifyFeedToken(
	db: Db,
	kind: FeedKind,
	token: string,
	now = new Date()
): { userId: string } | null {
	if (!token.startsWith(FEED_TOKEN_PREFIX)) return null;
	const row = db
		.select({
			id: feedTokens.id,
			userId: feedTokens.userId,
			kind: feedTokens.kind,
			lastUsedAt: feedTokens.lastUsedAt,
			status: users.status
		})
		.from(feedTokens)
		.innerJoin(users, eq(users.id, feedTokens.userId))
		.where(eq(feedTokens.hash, hashToken(token)))
		.get();
	if (!row || row.kind !== kind || row.status !== 'active') return null;

	if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
		db.update(feedTokens).set({ lastUsedAt: now }).where(eq(feedTokens.id, row.id)).run();
	}
	return { userId: row.userId };
}
