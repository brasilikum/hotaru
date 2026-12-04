// Queuing items for Readwise Reader and MyMind (SI-562): plain SQL, so it runs inside the
// transactions that star an item, save it to Raindrop, or hand out new items to rules. The
// scheduler sends what's queued (forwarding.ts, retryForwards). docs/forwarding.md
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
	FORWARD_KINDS,
	integrations,
	itemSaves,
	items,
	sources,
	type ForwardKind,
	type ForwardTrigger,
	type IntegrationSettings,
	type ItemFormat,
	type SaveTrigger
} from '../db/schema.ts';
import { WORDS_PER_MINUTE } from './item-text.ts';

/** A database or a transaction. */
type Tx = Pick<Db, 'select' | 'run'>;

export const DEFAULT_LONG_READ_MINUTES = 5;
export const MIN_LONG_READ_MINUTES = 1;
export const MAX_LONG_READ_MINUTES = 120;

/**
 * The routing a new connection starts with: the n8n chain's. Items saved to Raindrop go on; long
 * reads and videos to Readwise Reader, everything to MyMind.
 */
export const DEFAULT_ROUTING: Record<
	ForwardKind,
	{ sendOn: ForwardTrigger[]; formats: ItemFormat[] }
> = {
	readwise: { sendOn: ['raindrop'], formats: ['long', 'video'] },
	mymind: { sendOn: ['raindrop'], formats: ['long', 'video', 'quick'] }
};

/** The routing of a connection's settings, defaults filled in. */
export function routingOf(kind: ForwardKind, settings: IntegrationSettings) {
	return {
		sendOn: settings.sendOn ?? DEFAULT_ROUTING[kind].sendOn,
		formats: settings.formats ?? DEFAULT_ROUTING[kind].formats,
		longReadMinutes: settings.longReadMinutes ?? DEFAULT_LONG_READ_MINUTES
	};
}

/**
 * Words from which an item is a long read: where its reading time, as the cards show it (rounded
 * to the minute), reaches `minutes`.
 */
export const longReadWords = (minutes: number) => Math.ceil((minutes - 0.5) * WORDS_PER_MINUTE);

/**
 * What an item is: a video (YouTube), a long read (at least `longReadMinutes` to read), or a quick
 * read. The SQL in queueForwards() says the same.
 */
export function itemFormat(
	item: { sourceType: string; videoKind: string | null; wordCount: number | null },
	longReadMinutes: number
): ItemFormat {
	if (item.sourceType === 'youtube' || item.videoKind) return 'video';
	return (item.wordCount ?? 0) >= longReadWords(longReadMinutes) ? 'long' : 'quick';
}

/** The format in SQL, null while the text isn't extracted yet (videos are known at once). */
const formatSql = (minutes: number) => sql<ItemFormat | null>`case
	when ${sources.type} = 'youtube' or ${items.videoKind} is not null then 'video'
	when ${items.textExtractedAt} is null then null
	when coalesce(${items.wordCount}, 0) >= ${longReadWords(minutes)} then 'long'
	else 'quick' end`;

/**
 * Queues items for the user's Readwise Reader and MyMind connections whose routing sends items
 * on after `trigger` (a star, a Raindrop save). An item whose format is known already and isn't
 * one the routing sends is left out; one whose text isn't extracted yet is queued without a
 * format, and the scheduler decides once it knows. Items sent or queued before keep their save.
 */
export function queueForwards(
	tx: Tx,
	userId: string,
	itemIds: readonly string[],
	trigger: ForwardTrigger,
	now: Date
): void {
	if (!itemIds.length) return;
	const connections = tx
		.select({ kind: integrations.kind, settings: integrations.settings })
		.from(integrations)
		.where(and(eq(integrations.userId, userId), inArray(integrations.kind, [...FORWARD_KINDS])))
		.all();
	for (const connection of connections) {
		const kind = connection.kind as ForwardKind;
		const routing = routingOf(kind, connection.settings);
		if (!routing.sendOn.includes(trigger) || !routing.formats.length) continue;
		const format = formatSql(routing.longReadMinutes);
		tx.run(sql`
			insert into ${itemSaves}
				(user_id, item_id, kind, status, trigger, format, tags, attempts, next_attempt_at, created_at, updated_at)
			select ${userId}, ${items.id}, ${kind}, 'saving', ${trigger}, ${format}, '[]', 0,
				${now.getTime()}, ${now.getTime()}, ${now.getTime()}
			from ${items}
			join ${sources} on ${sources.id} = ${items.sourceId}
			where ${inArray(items.id, [...itemIds])} and ${items.url} is not null
				and (${format} is null or ${inArray(format, routing.formats)})
			on conflict do nothing`);
	}
}

/**
 * Queues items for one service, whatever the routing says: a rule's action. `target` is the
 * Readwise location or MyMind space, null for the connection's default. It replaces a send the
 * routing queued that hasn't gone out yet; a send that went, or another rule's, stays.
 */
export function queueSaves(
	tx: Tx,
	input: {
		userId: string;
		itemIds: readonly string[];
		kind: ForwardKind;
		trigger: SaveTrigger;
		target?: string | null;
		tags?: string[];
		now: Date;
	}
): void {
	if (!input.itemIds.length) return;
	const at = input.now.getTime();
	tx.run(sql`
		insert into ${itemSaves}
			(user_id, item_id, kind, status, trigger, target, tags, attempts, next_attempt_at, created_at, updated_at)
		select ${input.userId}, ${items.id}, ${input.kind}, 'saving', ${input.trigger},
			${input.target ?? null}, ${JSON.stringify(input.tags ?? [])}, 0, ${at}, ${at}, ${at}
		from ${items}
		where ${inArray(items.id, [...input.itemIds])} and ${items.url} is not null
		on conflict do update set
			trigger = excluded.trigger, target = excluded.target, tags = excluded.tags, format = null
		where ${itemSaves.status} = 'saving' and ${itemSaves.trigger} in ('star', 'raindrop')
			and ${itemSaves.attempts} = 0`);
}
