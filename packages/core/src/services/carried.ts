// Carried items (SI-572): when a new recipe moves an account's subscription to another source,
// the account's items go along as copies of its own. Sources and their items are shared, so a
// copy has a guid of its own, `carried:<user id>:<original guid>`: the source's fetches never
// take it for the post (they store the post anew for everyone else), backfills never give it
// to another account, and the account that carried it doesn't get the post a second time.
import { sql, type SQL } from 'drizzle-orm';
import { items } from '../db/schema.ts';

const CARRIED = 'carried:';

/** The prefix of the guids of the items a user carried. */
const prefixOf = (userId: string | SQL) => sql`(${CARRIED} || ${userId} || ':')`;

/** The guid of a user's copy of an item. A copy carried again keeps the original guid inside. */
export function carriedGuid(userId: string, guid: string): string {
	const original = guid.startsWith(CARRIED)
		? guid.slice(guid.indexOf(':', CARRIED.length) + 1)
		: guid;
	return `${CARRIED}${userId}:${original}`;
}

/**
 * A fetched item's guid, kept out of the carried namespace: a feed chooses its guids, and one
 * that starts with `carried:` would pass for an account's copy (hidden from that account,
 * deleted when it unfollows). Stable, so a refetch finds the item again.
 */
export function fetchedGuid(guid: string): string {
	return guid.startsWith(CARRIED) ? `fetched:${guid}` : guid;
}

/** SQL: the item (`items` in the query) is one of the posts, not someone's carried copy. */
export const notCarried = sql`substr(${items.guid}, 1, ${CARRIED.length}) <> ${CARRIED}`;

/** SQL: a guid column holds one of the user's carried copies. */
export function carriedBy(userId: string | SQL, guidColumn: SQL) {
	return sql`substr(${guidColumn}, 1, length(${prefixOf(userId)})) = ${prefixOf(userId)}`;
}

/**
 * SQL: the user carried a copy of this item (by guid, or by its link) into the source, so the
 * item itself would be a second one in their stream.
 */
export function holdsCarriedCopy(
	userId: string | SQL,
	sourceId: string | SQL,
	guid: string | SQL,
	url: string | null | SQL
) {
	return sql`exists (select 1 from ${items} c where c.source_id = ${sourceId}
		and ${carriedBy(userId, sql`c.guid`)}
		and (c.guid = ${prefixOf(userId)} || ${guid} or (${url} is not null and c.url = ${url})))`;
}
