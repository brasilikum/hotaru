import { and, eq, inArray, sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { Db } from '../db/client.ts';
import { items, sources, subscriptions, userItems } from '../db/schema.ts';
import { streamColumns } from './items.ts';

/**
 * Full-text search over everything in the user's stream (SI-530). The index (items_fts) is an
 * FTS5 table kept in sync by triggers on items and sources: migration 0007_full_text_search.
 * Its columns: the title, the text of the content (or the excerpt once content is pruned), the
 * author, and the source's own title.
 */
const itemsFts = sqliteTable('items_fts', {
	rowid: integer('rowid').notNull(),
	title: text('title'),
	body: text('body'),
	author: text('author'),
	source: text('source')
});

/** Column weights for bm25(): a hit in the title counts most. */
const WEIGHTS = { title: 10, body: 1, author: 3, source: 2 };

/** Columns a query can be limited to, as in `title:svelte`. */
const COLUMNS = ['title', 'body', 'author', 'source'] as const;

/** Marks around a hit in highlights and snippets: control characters no text contains. */
const OPEN = '\u0002';
const CLOSE = '\u0003';

/** Words of context around the hits in a snippet. */
const SNIPPET_TOKENS = 32;

export type SearchType = 'article' | 'video';
export type SearchSort = 'relevance' | 'newest';

export interface SearchOptions {
	/** Words, "exact phrases", -excluded words, word* prefixes, title: author: source: body:. */
	query: string;
	sourceId?: string;
	/** video: YouTube items. article: everything else. */
	type?: SearchType;
	/** Published at or after. */
	from?: Date;
	/** Published before. */
	to?: Date;
	/** true: starred items only. false: unstarred only. */
	starred?: boolean;
	/** true: read items only. false: unread only. */
	read?: boolean;
	/** relevance (default): best matches first. newest: newest first. */
	sort?: SearchSort;
	limit?: number;
	offset?: number;
}

/** A piece of a highlighted text: `match` pieces are what the query found. */
export interface TextPart {
	text: string;
	match: boolean;
}

/**
 * Turns what a person types into an FTS5 query, or null when nothing searchable is left.
 * Every word is quoted, so FTS5 operators and punctuation in the input can't break the query.
 * Words are ANDed; the last plain word is a prefix (search as you type), and so is any word
 * typed with a trailing `*`.
 */
export function toMatchQuery(input: string): string | null {
	const terms: { phrase: string; negate: boolean; column?: string; prefix: boolean }[] = [];
	let lastQuoted = false;
	const pattern = /(-)?(?:(\w+):)?(?:"([^"]*)"?|(\S+))/gu;
	for (const [, minus, columnName, quoted, bare] of input.matchAll(pattern)) {
		const column = COLUMNS.find((c) => c === columnName?.toLowerCase());
		// An unknown "word:" is part of the word, like "re:invent".
		let phrase = quoted ?? (columnName && !column ? `${columnName}:${bare ?? ''}` : (bare ?? ''));
		const starred = quoted === undefined && phrase.endsWith('*');
		if (starred) phrase = phrase.replace(/\*+$/, '');
		// FTS5 drops punctuation; a term without a letter or digit would match nothing.
		if (!/[\p{L}\p{N}]/u.test(phrase)) continue;
		terms.push({ phrase, negate: Boolean(minus), column, prefix: starred });
		lastQuoted = quoted !== undefined;
	}
	if (!terms.some((t) => !t.negate)) return null;
	// Still typing the last word: match it as a prefix.
	const last = terms.at(-1)!;
	if (!last.negate && !lastQuoted && !/\s$/.test(input)) last.prefix = true;

	const render = (t: (typeof terms)[number]) => {
		const quoted = `"${t.phrase.replaceAll('"', '""')}"${t.prefix ? '*' : ''}`;
		return t.column ? `${t.column} : ${quoted}` : quoted;
	};
	const wanted = terms.filter((t) => !t.negate).map(render);
	const unwanted = terms.filter((t) => t.negate).map(render);
	return wanted.join(' AND ') + unwanted.map((t) => ` NOT ${t}`).join('');
}

/** Splits text marked with OPEN/CLOSE into plain and matching parts. */
export function textParts(marked: string | null | undefined): TextPart[] {
	if (!marked) return [];
	const parts: TextPart[] = [];
	let match = false;
	for (const piece of marked.split(new RegExp(`([${OPEN}${CLOSE}])`, 'u'))) {
		if (piece === OPEN) match = true;
		else if (piece === CLOSE) match = false;
		else if (piece) parts.push({ text: piece, match });
	}
	return parts;
}

/**
 * The user's items that match the query, with the title and a snippet of the text highlighted.
 * Searches every item the user has, including paused and unfollowed sources (starred items).
 *
 * Two steps: first the IDs of one page, ranked; then highlights and snippets for that page only.
 * In one query, SQLite would build a snippet for every match before sorting.
 */
export function searchItems(db: Db, userId: string, options: SearchOptions) {
	const match = toMatchQuery(options.query);
	if (!match) return [];
	const page = db.all<{ rowid: number }>(searchPageQuery(db, userId, match, options));
	if (!page.length) return [];

	const rowids = page.map((row) => row.rowid);
	const rows = db
		.select({
			...streamColumns,
			rowid: itemsFts.rowid,
			titleMarked: sql<string>`highlight(items_fts, 0, ${OPEN}, ${CLOSE})`,
			snippetMarked: sql<
				string | null
			>`snippet(items_fts, 1, ${OPEN}, ${CLOSE}, '…', ${SNIPPET_TOKENS})`
		})
		.from(itemsFts)
		.innerJoin(items, eq(items.searchRowid, itemsFts.rowid))
		.innerJoin(userItems, and(eq(userItems.itemId, items.id), eq(userItems.userId, userId)))
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.leftJoin(
			subscriptions,
			and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userId))
		)
		.where(and(sql`items_fts match ${match}`, inArray(itemsFts.rowid, rowids)))
		.all();

	const byRowid = new Map(
		rows.map(({ rowid, titleMarked, snippetMarked, ...item }) => [
			rowid,
			{ ...item, titleParts: textParts(titleMarked), snippet: textParts(snippetMarked) }
		])
	);
	// In the page's order.
	return page.flatMap(({ rowid }) => byRowid.get(rowid) ?? []);
}

/** One result of searchItems(). */
export type SearchResult = ReturnType<typeof searchItems>[number];

/** Below this many items, filters count as narrow: rank within them instead (searchPageQuery). */
const NARROW_FILTER = 20_000;

/**
 * Whether the filters leave none, few or many of the user's items. A source or "starred only" always does; for
 * read state and dates, count (on user_items alone, capped, so the count stays cheap).
 */
function narrowFilters(
	db: Db,
	userId: string,
	options: SearchOptions
): 'none' | 'narrow' | 'broad' {
	if (options.sourceId || options.starred === true) return 'narrow';
	const conditions = userItemFilters(options);
	if (!conditions.length) return 'broad';
	const counted = db.get<{ n: number }>(sql`select count(*) as n from (
		select 1 from user_items u where u.user_id = ${userId} ${sql.join(conditions, sql` `)}
		limit ${NARROW_FILTER + 1})`);
	const n = counted?.n ?? 0;
	return n === 0 ? 'none' : n <= NARROW_FILTER ? 'narrow' : 'broad';
}

/** The filters on the user's own state of an item (alias u). */
function userItemFilters(options: SearchOptions) {
	return [
		options.from ? sql`and u.published_at >= ${options.from.getTime()}` : undefined,
		options.to ? sql`and u.published_at < ${options.to.getTime()}` : undefined,
		options.starred === true ? sql`and u.starred_at is not null` : undefined,
		options.starred === false ? sql`and u.starred_at is null` : undefined,
		options.read === true ? sql`and u.read_at is not null` : undefined,
		options.read === false ? sql`and u.read_at is null` : undefined
	].filter((f) => f !== undefined);
}

/**
 * The query behind searchItems()' first step: the index rows of one page, in order. Each plan
 * hands its order to an index, so a page costs about the same whether a query matches ten items
 * or every item (SI-530: < 200 ms on a year of items, about 180,000):
 *
 * - newest: walk the user's stream index (user_id, published_at) newest first, and keep the
 *   items in the set of matches. Sorting every match by date instead: ~200 ms for a common word.
 * - relevance: FTS5 yields matches best first (`order by rank`, weighted by `rank match`).
 *   With broad filters (or none), CROSS JOIN keeps FTS5 in front, and the filters check rows
 *   only until the page is full. Left to itself, SQLite may start from user_items and probe the
 *   index once per row: seconds.
 * - relevance, narrow filters: few items pass, so FTS5 in front would check nearly every match.
 *   Collect the filtered items first, and rank the matches among them.
 */
export function searchPageQuery(db: Db, userId: string, match: string, options: SearchOptions) {
	const { sort = 'relevance', limit = 30, offset = 0 } = options;
	const filters = sql.join(
		[
			options.sourceId ? sql`and i.source_id = ${options.sourceId}` : undefined,
			options.type === 'video' ? sql`and s.type = 'youtube'` : undefined,
			options.type === 'article' ? sql`and s.type <> 'youtube'` : undefined,
			...userItemFilters(options)
		].filter((f) => f !== undefined),
		sql` `
	);
	const page = sql`limit ${Math.min(100, Math.max(1, limit))} offset ${Math.max(0, offset)}`;
	const weights = `bm25(${WEIGHTS.title}, ${WEIGHTS.body}, ${WEIGHTS.author}, ${WEIGHTS.source})`;

	if (sort === 'newest') {
		return sql`select i.search_rowid as rowid
			from user_items u
			join items i on i.id = u.item_id
			join sources s on s.id = i.source_id
			where u.user_id = ${userId} ${filters}
				and i.search_rowid in (select rowid from items_fts where items_fts match ${match})
			order by u.published_at desc, u.item_id desc
			${page}`;
	}

	const narrowness = narrowFilters(db, userId, options);
	// Nothing passes the filters: skip ranking every match for nothing.
	if (narrowness === 'none') return sql`select 0 as rowid where 0`;
	if (narrowness === 'narrow') {
		// A source's items come from its index on items; everything else from user_items.
		const filtered = options.sourceId
			? sql`select i.search_rowid from items i
				cross join user_items u cross join sources s
				where i.source_id = ${options.sourceId} and u.user_id = ${userId} and u.item_id = i.id
					and s.id = i.source_id ${filters}`
			: sql`select i.search_rowid from user_items u
				cross join items i cross join sources s
				where u.user_id = ${userId} and i.id = u.item_id and s.id = i.source_id ${filters}`;
		// The + keeps the IN a filter, so FTS5 still yields best first.
		return sql`select rowid from items_fts
			where items_fts match ${match} and rank match ${weights}
				and +rowid in (${filtered})
			order by rank
			${page}`;
	}

	return sql`select items_fts.rowid as rowid
		from items_fts
		cross join items i
		cross join user_items u
		cross join sources s
		where items_fts match ${match} and rank match ${weights}
			and i.search_rowid = items_fts.rowid
			and u.item_id = i.id and u.user_id = ${userId}
			and s.id = i.source_id ${filters}
		order by rank
		${page}`;
}
