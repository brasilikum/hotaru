// Keywords (SI-537): what an item is about, and how much the user cares. The keywords stage
// (pipeline/stages/keywords.ts) gives every item 1–5 of them, reusing the user's own; the user
// weighs, pauses, renames, merges and deletes them under Settings → Keywords. Not the tags on
// sources (tags.ts), which are folders. Weights are read when ranking (SI-542), never stored in
// a score, so a change counts at once. docs/keywords.md
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { itemKeywords, keywords, userItems } from '../db/schema.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const MIN_KEYWORD_WEIGHT = -100;
export const MAX_KEYWORD_WEIGHT = 100;
export const MAX_KEYWORD_LENGTH = 40;
/** Keywords on one item. */
export const MAX_ITEM_KEYWORDS = 5;
/**
 * Keywords one user can have. At the limit, the stage only reuses existing ones, so the list
 * doesn't grow into thousands of one-off words.
 */
export const MAX_KEYWORDS = 500;

export interface KeywordView {
	id: string;
	name: string;
	/** Interest, −100 … +100, 0 neutral. */
	weight: number;
	/** Not given to new items, and its weight doesn't count. */
	paused: boolean;
	/** How many of the user's items have it. */
	itemCount: number;
}

/** A keyword as items show it. */
export interface ItemKeyword {
	id: string;
	name: string;
	weight: number;
	paused: boolean;
}

export type KeywordErrorKind = 'not_found' | 'invalid' | 'conflict' | 'too_many';

/** Why a keyword change was refused. `conflict` names the keyword that already has the name. */
export class KeywordError extends Error {
	readonly kind: KeywordErrorKind;
	readonly conflict: KeywordView | undefined;
	constructor(kind: KeywordErrorKind, message: string, conflict?: KeywordView) {
		super(message);
		this.name = 'KeywordError';
		this.kind = kind;
		this.conflict = conflict;
	}
}

/**
 * A keyword as stored: whitespace tidied, a leading # and surrounding quotes or dots dropped, at
 * most 40 characters. Empty when nothing is left, or when it has a comma.
 */
export function normalizeKeyword(name: string): string {
	const clean = name
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^#+/, '')
		.replace(/^["'“”‘’]+|["'“”‘’.]+$/g, '')
		.trim()
		.slice(0, MAX_KEYWORD_LENGTH)
		.trim();
	return clean.includes(',') ? '' : clean;
}

function cleanName(name: string): string {
	if (name.includes(',')) throw new KeywordError('invalid', 'A keyword can’t contain a comma.');
	const clean = normalizeKeyword(name);
	if (!clean) throw new KeywordError('invalid', 'Enter a name for the keyword.');
	return clean;
}

/** A weight within −100 … +100, as a whole number, or undefined. */
export function validKeywordWeight(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
	if (value < MIN_KEYWORD_WEIGHT || value > MAX_KEYWORD_WEIGHT) return undefined;
	return Math.round(value);
}

const itemCount = sql<number>`(select count(*) from ${itemKeywords} where ${itemKeywords.keywordId} = ${keywords.id})`;

/**
 * The user's keywords with how many items have each, by name. `query` keeps those whose name
 * contains it, ignoring case.
 */
export function listKeywords(
	db: Db | Tx,
	userId: string,
	{ ids, query }: { ids?: string[]; query?: string } = {}
): KeywordView[] {
	const needle = query?.trim().toLowerCase();
	return db
		.select({
			id: keywords.id,
			name: keywords.name,
			weight: keywords.weight,
			paused: keywords.paused,
			itemCount
		})
		.from(keywords)
		.where(
			and(
				eq(keywords.userId, userId),
				ids ? inArray(keywords.id, ids) : undefined,
				needle ? sql`instr(lower(${keywords.name}), ${needle}) > 0` : undefined
			)
		)
		.orderBy(asc(sql`lower(${keywords.name})`))
		.all();
}

/** One of the user's keywords with its count, or undefined. */
export function getKeyword(db: Db | Tx, userId: string, keywordId: string) {
	return listKeywords(db, userId, { ids: [keywordId] })[0];
}

/** The user's keyword with this name, ignoring case. */
function findByName(tx: Db | Tx, userId: string, name: string, except?: string) {
	const found = tx
		.select({ id: keywords.id })
		.from(keywords)
		.where(
			and(
				eq(keywords.userId, userId),
				sql`lower(${keywords.name}) = lower(${name})`,
				except ? ne(keywords.id, except) : undefined
			)
		)
		.get();
	return found && getKeyword(tx, userId, found.id);
}

function ownedKeywords(tx: Db | Tx, userId: string, keywordIds: string[]) {
	const found = tx
		.select({ id: keywords.id })
		.from(keywords)
		.where(and(eq(keywords.userId, userId), inArray(keywords.id, keywordIds)))
		.all();
	if (found.length !== new Set(keywordIds).size)
		throw new KeywordError('not_found', 'No such keyword.');
}

const keywordTotal = (tx: Db | Tx, userId: string) =>
	tx
		.select({ n: sql<number>`count(*)` })
		.from(keywords)
		.where(eq(keywords.userId, userId))
		.get()?.n ?? 0;

/**
 * Adds a keyword before any item has it, for example to weigh a topic down from the start.
 * Throws `conflict` when the user has one with that name (any case).
 */
export function createKeyword(
	db: Db,
	userId: string,
	input: { name: string; weight?: number }
): KeywordView {
	const name = cleanName(input.name);
	const weight = input.weight === undefined ? 0 : validKeywordWeight(input.weight);
	if (weight === undefined) throw new KeywordError('invalid', 'A weight goes from −100 to +100.');
	return db.transaction((tx) => {
		const existing = findByName(tx, userId, name);
		if (existing)
			throw new KeywordError(
				'conflict',
				`You already have a keyword “${existing.name}”.`,
				existing
			);
		if (keywordTotal(tx, userId) >= MAX_KEYWORDS)
			throw new KeywordError('too_many', `You can have at most ${MAX_KEYWORDS} keywords.`);
		const [row] = tx
			.insert(keywords)
			.values({ userId, name, weight })
			.returning({ id: keywords.id })
			.all();
		return getKeyword(tx, userId, row!.id)!;
	}, IMMEDIATE);
}

export interface KeywordPatch {
	name?: string;
	/** With `name`: when another keyword has the name, merge the two instead of refusing. */
	merge?: boolean;
	weight?: number;
	paused?: boolean;
}

/**
 * Changes a keyword: its name, weight or pause. A new name another keyword already has throws
 * `conflict` with that keyword, unless `merge` is set: then both become one. A change of case
 * only is a rename.
 */
export function updateKeyword(
	db: Db,
	userId: string,
	keywordId: string,
	patch: KeywordPatch
): KeywordView {
	const name = patch.name === undefined ? undefined : cleanName(patch.name);
	const weight = patch.weight === undefined ? undefined : validKeywordWeight(patch.weight);
	if (patch.weight !== undefined && weight === undefined)
		throw new KeywordError('invalid', 'A weight goes from −100 to +100.');
	return db.transaction((tx) => {
		ownedKeywords(tx, userId, [keywordId]);
		let id = keywordId;
		if (name !== undefined) {
			const other = findByName(tx, userId, name, keywordId);
			if (other && !patch.merge)
				throw new KeywordError('conflict', `You already have a keyword “${other.name}”.`, other);
			id = other ? mergeInto(tx, userId, [keywordId, other.id], name).id : keywordId;
			if (!other) tx.update(keywords).set({ name }).where(eq(keywords.id, id)).run();
		}
		if (weight !== undefined || patch.paused !== undefined)
			tx.update(keywords)
				.set({
					...(weight !== undefined ? { weight } : {}),
					...(patch.paused !== undefined ? { paused: patch.paused } : {})
				})
				.where(eq(keywords.id, id))
				.run();
		return getKeyword(tx, userId, id)!;
	}, IMMEDIATE);
}

/**
 * Merges keywords into one named `name`. Every item that had any of them has the merged one.
 * When another keyword already has that name (any case), it is merged in too. The merged
 * keyword keeps the weight and pause of the one that keeps its id.
 */
export function mergeKeywords(
	db: Db,
	userId: string,
	keywordIds: string[],
	name: string
): KeywordView {
	const clean = cleanName(name);
	const ids = [...new Set(keywordIds)];
	if (!ids.length) throw new KeywordError('invalid', 'Pick the keywords to merge.');
	return db.transaction((tx) => {
		ownedKeywords(tx, userId, ids);
		const other = findByName(tx, userId, clean);
		if (other && !ids.includes(other.id)) ids.push(other.id);
		return mergeInto(tx, userId, ids, clean);
	}, IMMEDIATE);
}

function mergeInto(tx: Tx, userId: string, ids: string[], name: string): KeywordView {
	// Keep the keyword that already has the name, so its id and weight stay; otherwise the first.
	const keep = findByName(tx, userId, name)?.id;
	const target = keep && ids.includes(keep) ? keep : ids[0]!;
	const others = ids.filter((id) => id !== target);
	if (others.length) {
		tx.run(sql`
			insert into ${itemKeywords} (user_id, item_id, keyword_id, created_at)
			select ${itemKeywords.userId}, ${itemKeywords.itemId}, ${target}, min(${itemKeywords.createdAt})
			from ${itemKeywords}
			where ${inArray(itemKeywords.keywordId, others)}
			group by ${itemKeywords.userId}, ${itemKeywords.itemId}
			on conflict do nothing
		`);
		tx.delete(keywords)
			.where(and(eq(keywords.userId, userId), inArray(keywords.id, others)))
			.run();
	}
	tx.update(keywords).set({ name }).where(eq(keywords.id, target)).run();
	return getKeyword(tx, userId, target)!;
}

/** Deletes a keyword and takes it off every item. False when it isn't the user's. */
export function deleteKeyword(db: Db, userId: string, keywordId: string): boolean {
	return (
		db
			.delete(keywords)
			.where(and(eq(keywords.id, keywordId), eq(keywords.userId, userId)))
			.run().changes > 0
	);
}

/** How many of the user's keywords the stage shows the model, so it reuses them. */
export const VOCABULARY_SIZE = 200;

/**
 * The keywords the stage offers the model: the user's most used ones that aren't paused, then
 * sorted by name, so the prompt stays the same from item to item and its start can be cached.
 */
export function keywordVocabulary(db: Db, userId: string, limit = VOCABULARY_SIZE): string[] {
	return db
		.select({ name: keywords.name })
		.from(keywords)
		.where(and(eq(keywords.userId, userId), eq(keywords.paused, false)))
		.orderBy(sql`${itemCount} desc`, asc(sql`lower(${keywords.name})`))
		.limit(limit)
		.all()
		.map((k) => k.name)
		.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/**
 * Gives the user's item these keywords, in place of those the stage gave it before. A name the
 * user has (any case) is that keyword; a paused one is left out. A new name becomes a keyword
 * while the user has fewer than MAX_KEYWORDS. Items keep the paused keywords they had. Runs
 * again harmlessly. Returns the keywords the item has now.
 */
export function assignKeywords(
	db: Db,
	userId: string,
	itemId: string,
	names: string[],
	now: Date
): ItemKeyword[] {
	const wanted = new Map<string, string>();
	for (const raw of names) {
		const name = normalizeKeyword(raw);
		if (name && !wanted.has(name.toLowerCase())) wanted.set(name.toLowerCase(), name);
	}
	db.transaction((tx) => {
		const onStream = tx
			.select({ itemId: userItems.itemId })
			.from(userItems)
			.where(and(eq(userItems.userId, userId), eq(userItems.itemId, itemId)))
			.get();
		if (!onStream) return;
		tx.delete(itemKeywords)
			.where(
				and(
					eq(itemKeywords.userId, userId),
					eq(itemKeywords.itemId, itemId),
					sql`${itemKeywords.keywordId} in (select ${keywords.id} from ${keywords} where ${keywords.userId} = ${userId} and ${keywords.paused} = 0)`
				)
			)
			.run();
		let total = keywordTotal(tx, userId);
		let assigned = 0;
		for (const name of wanted.values()) {
			if (assigned >= MAX_ITEM_KEYWORDS) break;
			const existing = tx
				.select({ id: keywords.id, paused: keywords.paused })
				.from(keywords)
				.where(and(eq(keywords.userId, userId), sql`lower(${keywords.name}) = lower(${name})`))
				.get();
			let keywordId = existing && !existing.paused ? existing.id : undefined;
			if (!existing && total < MAX_KEYWORDS) {
				keywordId = tx
					.insert(keywords)
					.values({ userId, name })
					.returning({ id: keywords.id })
					.get().id;
				total++;
			}
			if (!keywordId) continue;
			tx.insert(itemKeywords)
				.values({ userId, itemId, keywordId, createdAt: now })
				.onConflictDoNothing()
				.run();
			assigned++;
		}
	}, IMMEDIATE);
	return keywordsOfItem(db, userId, itemId);
}

/** The keywords of the user's item, most wanted first. */
export function keywordsOfItem(db: Db, userId: string, itemId: string): ItemKeyword[] {
	return db
		.select({
			id: keywords.id,
			name: keywords.name,
			weight: keywords.weight,
			paused: keywords.paused
		})
		.from(itemKeywords)
		.innerJoin(keywords, eq(keywords.id, itemKeywords.keywordId))
		.where(and(eq(itemKeywords.userId, userId), eq(itemKeywords.itemId, itemId)))
		.orderBy(sql`${keywords.weight} desc`, asc(sql`lower(${keywords.name})`))
		.all();
}
