import { and, isNotNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { items, userItems } from '../db/schema.ts';

/**
 * How long full item content is kept. After that, only the metadata stays (title, URL,
 * excerpt, dates, user state), which is enough for the stream, search by title and stats.
 * 500 items/day at ~20 KB of content is ~3.6 GB a year; metadata alone is a few hundred MB.
 */
export const CONTENT_RETENTION_DAYS = 90;

/**
 * Removes the full content of items older than the retention period, unless a user starred
 * them. Keeps the row, so links, votes and duplicate detection by URL still work.
 * Returns the number of pruned items.
 */
export function pruneItemContent(
	db: Db,
	{ now = new Date(), keepDays = CONTENT_RETENTION_DAYS }: { now?: Date; keepDays?: number } = {}
): number {
	const cutoff = new Date(now.getTime() - keepDays * 86_400_000);
	const result = db
		.update(items)
		.set({ content: null, text: null, contentPrunedAt: now })
		.where(
			and(
				lt(items.publishedAt, cutoff),
				or(isNotNull(items.content), isNotNull(items.text)),
				sql`not exists (select 1 from ${userItems} where ${userItems.itemId} = ${items.id} and ${userItems.starredAt} is not null)`
			)
		)
		.run();
	return result.changes;
}
