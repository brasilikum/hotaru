/**
 * Managing a user's tags as a whole: list them with counts, create, rename, merge, delete.
 * Tags on one subscription are changed in sources.ts. A tag exists only while a source carries
 * it, so a new tag starts with at least one source.
 */
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { subscriptions, subscriptionTags, tags } from '../db/schema.ts';
import { MAX_TAGS, normalizeTags } from './sources.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface TagView {
	id: string;
	name: string;
	/** How many of the user's subscriptions carry the tag. */
	sourceCount: number;
}

export type TagErrorKind = 'not_found' | 'invalid' | 'conflict' | 'too_many';

/** Why a tag change was refused. `conflict` names the tag that already has the name. */
export class TagError extends Error {
	readonly kind: TagErrorKind;
	readonly conflict: TagView | undefined;
	constructor(kind: TagErrorKind, message: string, conflict?: TagView) {
		super(message);
		this.name = 'TagError';
		this.kind = kind;
		this.conflict = conflict;
	}
}

/** Every tag of the user with how many sources carry it, by name. */
export function listTagCounts(db: Db | Tx, userId: string, ids?: string[]): TagView[] {
	return db
		.select({
			id: tags.id,
			name: tags.name,
			sourceCount: sql<number>`(select count(*) from ${subscriptionTags} where ${subscriptionTags.tagId} = ${tags.id})`
		})
		.from(tags)
		.where(and(eq(tags.userId, userId), ids ? inArray(tags.id, ids) : undefined))
		.orderBy(asc(sql`lower(${tags.name})`))
		.all();
}

/** One of the user's tags with its count, or undefined. */
export function getTag(db: Db | Tx, userId: string, tagId: string): TagView | undefined {
	return listTagCounts(db, userId, [tagId])[0];
}

/** A tag name as stored: whitespace tidied, at most 60 characters. Throws when empty. */
function cleanName(name: string): string {
	const [clean] = normalizeTags([name]);
	if (!clean) throw new TagError('invalid', 'Enter a name for the tag.');
	if (clean.includes(',')) throw new TagError('invalid', 'A tag name can’t contain a comma.');
	return clean;
}

/** The user's tag with this name, ignoring case. */
function findByName(tx: Db | Tx, userId: string, name: string, except?: string) {
	const found = tx
		.select({ id: tags.id })
		.from(tags)
		.where(
			and(
				eq(tags.userId, userId),
				sql`lower(${tags.name}) = lower(${name})`,
				except ? ne(tags.id, except) : undefined
			)
		)
		.get();
	return found && getTag(tx, userId, found.id);
}

function ownedTags(tx: Db | Tx, userId: string, tagIds: string[]) {
	const found = tx
		.select({ id: tags.id })
		.from(tags)
		.where(and(eq(tags.userId, userId), inArray(tags.id, tagIds)))
		.all();
	if (found.length !== new Set(tagIds).size) throw new TagError('not_found', 'No such tag.');
}

/**
 * Creates a tag on the given subscriptions. Throws `conflict` when the user already has a tag
 * with that name (any case), and `too_many` when a source already carries the most tags.
 */
export function createTag(
	db: Db,
	userId: string,
	input: { name: string; subscriptionIds: string[] }
): TagView {
	const name = cleanName(input.name);
	const subscriptionIds = [...new Set(input.subscriptionIds)];
	if (!subscriptionIds.length) {
		throw new TagError('invalid', 'Pick at least one source for the tag.');
	}
	return db.transaction((tx) => {
		const existing = findByName(tx, userId, name);
		if (existing)
			throw new TagError('conflict', `You already have a tag “${existing.name}”.`, existing);

		const owned = tx
			.select({ id: subscriptions.id })
			.from(subscriptions)
			.where(and(eq(subscriptions.userId, userId), inArray(subscriptions.id, subscriptionIds)))
			.all();
		if (owned.length !== subscriptionIds.length) {
			throw new TagError('not_found', 'You don’t follow one of those sources.');
		}
		const full = tx
			.select({ id: subscriptionTags.subscriptionId })
			.from(subscriptionTags)
			.where(inArray(subscriptionTags.subscriptionId, subscriptionIds))
			.groupBy(subscriptionTags.subscriptionId)
			.having(sql`count(*) >= ${MAX_TAGS}`)
			.all();
		if (full.length) {
			throw new TagError('too_many', `A source can carry at most ${MAX_TAGS} tags.`);
		}

		const [tag] = tx.insert(tags).values({ userId, name }).returning({ id: tags.id }).all();
		tx.insert(subscriptionTags)
			.values(subscriptionIds.map((subscriptionId) => ({ subscriptionId, tagId: tag!.id })))
			.run();
		return getTag(tx, userId, tag!.id)!;
	}, IMMEDIATE);
}

/**
 * Renames a tag. A change of case only is a rename. When another tag already has the name,
 * it throws `conflict` with that tag, unless `merge` is set: then both become one tag.
 */
export function renameTag(
	db: Db,
	userId: string,
	tagId: string,
	newName: string,
	opts: { merge?: boolean } = {}
): TagView {
	const name = cleanName(newName);
	return db.transaction((tx) => {
		ownedTags(tx, userId, [tagId]);
		const other = findByName(tx, userId, name, tagId);
		if (other) {
			if (!opts.merge) {
				throw new TagError('conflict', `You already have a tag “${other.name}”.`, other);
			}
			return mergeInto(tx, userId, [tagId, other.id], name);
		}
		tx.update(tags).set({ name }).where(eq(tags.id, tagId)).run();
		return getTag(tx, userId, tagId)!;
	}, IMMEDIATE);
}

/**
 * Merges tags into one named `name`. Every source that carried any of them carries the merged
 * tag. When another tag already has that name (any case), it is merged in too.
 */
export function mergeTags(db: Db, userId: string, tagIds: string[], name: string): TagView {
	const clean = cleanName(name);
	const ids = [...new Set(tagIds)];
	if (!ids.length) throw new TagError('invalid', 'Pick the tags to merge.');
	return db.transaction((tx) => {
		ownedTags(tx, userId, ids);
		const other = findByName(tx, userId, clean);
		if (other && !ids.includes(other.id)) ids.push(other.id);
		return mergeInto(tx, userId, ids, clean);
	}, IMMEDIATE);
}

function mergeInto(tx: Tx, userId: string, ids: string[], name: string): TagView {
	// Keep the tag that already has the name, so its id stays; otherwise the first.
	const keep = findByName(tx, userId, name)?.id;
	const target = keep && ids.includes(keep) ? keep : ids[0]!;
	const others = ids.filter((id) => id !== target);
	if (others.length) {
		tx.run(sql`
			insert into ${subscriptionTags} (subscription_id, tag_id)
			select distinct ${subscriptionTags.subscriptionId}, ${target} from ${subscriptionTags}
			where ${inArray(subscriptionTags.tagId, others)}
			on conflict do nothing
		`);
		tx.delete(tags)
			.where(and(eq(tags.userId, userId), inArray(tags.id, others)))
			.run();
	}
	tx.update(tags).set({ name }).where(eq(tags.id, target)).run();
	return getTag(tx, userId, target)!;
}

/** Deletes a tag. Sources that carried it stay. Returns false when it isn't the user's. */
export function deleteTag(db: Db, userId: string, tagId: string): boolean {
	return db.transaction((tx) => {
		const owned = tx
			.select({ id: tags.id })
			.from(tags)
			.where(and(eq(tags.id, tagId), eq(tags.userId, userId)))
			.get();
		if (!owned) return false;
		tx.delete(subscriptionTags).where(eq(subscriptionTags.tagId, tagId)).run();
		tx.delete(tags).where(eq(tags.id, tagId)).run();
		return true;
	}, IMMEDIATE);
}
