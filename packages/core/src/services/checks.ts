// A user's own checks on items (SI-567): "Is this sponsored?", "left or right?", "which camp?".
// The gate's jev call asks them next to Hype, Facts and Signal (pipeline/stages/triage.ts), and
// the answers are stored per user and item. docs/checks.md
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, max, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import {
	CHECK_COLORS,
	CHECK_TYPES,
	checkAnswers,
	checks,
	type CheckColors,
	type CheckType
} from '../db/schema.ts';

/**
 * At most this many checks per user. Each adds one or two questions to every item's jev call,
 * so the limit also caps what a user adds to the call (SI-563).
 */
export const MAX_CHECKS = 10;
export const MAX_CHECK_NAME_LENGTH = 40;
export const MAX_CHECK_QUESTION_LENGTH = 300;
export const MAX_CHECK_END_LENGTH = 80;
export const MIN_CHECK_LEVELS = 2;
export const MAX_CHECK_LEVELS = 10;
export const DEFAULT_CHECK_LEVELS = 5;
export const MIN_CHECK_OPTIONS = 2;
export const MAX_CHECK_OPTIONS = 8;
export const MAX_CHECK_OPTION_LENGTH = 60;
/** A check shows on an item when jev thinks it applies at least this likely. */
export const CHECK_APPLIES_THRESHOLD = 0.5;

/** The Lucide icons a check can use. The web app maps each name to its component. */
export const CHECK_ICONS = [
	'scale',
	'landmark',
	'vote',
	'flag',
	'megaphone',
	'badge-dollar-sign',
	'shopping-cart',
	'bot',
	'cpu',
	'brain',
	'lightbulb',
	'graduation-cap',
	'book-open',
	'microscope',
	'heart',
	'thumbs-up',
	'face-slightly-smiling',
	'face-angry',
	'flame',
	'shield',
	'eye',
	'compass',
	'globe',
	'leaf',
	'users',
	'hammer',
	'sparkles',
	'circle-question-mark'
] as const;
export type CheckIcon = (typeof CHECK_ICONS)[number];

export { CHECK_COLORS, CHECK_TYPES, type CheckColors, type CheckType };

export type CheckErrorKind = 'not_found' | 'invalid' | 'too_many';

export class CheckError extends Error {
	readonly kind: CheckErrorKind;
	constructor(kind: CheckErrorKind, message: string) {
		super(message);
		this.name = 'CheckError';
		this.kind = kind;
	}
}

/** What a check asks. Plain JSON: the gate keeps it in its memo. */
export type CheckSpec = {
	id: string;
	type: CheckType;
	question: string;
	/** What 0 means: "No", or the left end of a scale. Null for a choice. */
	low: string | null;
	/** What 1 means: "Yes", or the right end. Null for a choice. */
	high: string | null;
	/** A scale's levels; null otherwise. */
	levels: number | null;
	/** A choice's options; null otherwise. */
	options: string[] | null;
};

/** A check as the settings and the API show it. */
export interface Check extends CheckSpec {
	/** A scale's levels in words, as jev is asked them: "Clearly “Left”", "Mostly “Left”", … */
	scaleLabels: string[] | null;
	name: string;
	icon: CheckIcon;
	colors: CheckColors;
	enabled: boolean;
	position: number;
	createdAt: Date;
	updatedAt: Date;
}

export interface CheckInput {
	name: string;
	icon: string;
	type: CheckType;
	question: string;
	low?: string | null;
	high?: string | null;
	levels?: number | null;
	options?: string[] | null;
	colors?: CheckColors;
	enabled?: boolean;
}

export type CheckPatch = Partial<CheckInput> & { position?: number };

/** A stored answer, as stream items carry it. */
export type CheckAnswer = {
	checkId: string;
	/** How likely the check applies to the item, 0–1. Null for yes/no, which always applies. */
	applies: number | null;
	/** 0–1: the probability of yes, the position on the scale, or the chosen option's probability. */
	value: number;
	/** For a choice: the chosen option's index. */
	choice: number | null;
};

/**
 * A check's answer from a model call. Plain JSON, for the gate's memo. `asked` is the
 * fingerprint of the question it answers (checkFingerprint()), so an answer to a check that
 * changed meanwhile isn't stored.
 */
export type CheckResult = CheckAnswer & { asked: string };

/** A short hash of what a check asks: it changes when its answers would. */
export function checkFingerprint(check: Omit<CheckSpec, 'id'>): string {
	return createHash('sha256')
		.update(
			JSON.stringify([
				check.type,
				check.question,
				check.low,
				check.high,
				check.levels,
				check.options
			])
		)
		.digest('hex')
		.slice(0, 16);
}

const clean = (value: unknown) =>
	typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

function text(value: unknown, field: string, maxLength: number): string {
	const result = clean(value);
	if (!result) throw new CheckError('invalid', `The ${field} is missing.`);
	if (result.length > maxLength)
		throw new CheckError('invalid', `The ${field} is longer than ${maxLength} characters.`);
	return result;
}

/** The input as it is stored, or a CheckError('invalid') that says what's wrong. */
export function normalizeCheck(input: CheckInput): Omit<CheckSpec, 'id'> & {
	name: string;
	icon: CheckIcon;
	colors: CheckColors;
	enabled: boolean;
} {
	if (!CHECK_TYPES.includes(input.type))
		throw new CheckError('invalid', `The type must be one of: ${CHECK_TYPES.join(', ')}.`);
	if (!CHECK_ICONS.includes(input.icon as CheckIcon))
		throw new CheckError('invalid', 'Pick an icon from the list.');
	const colors = input.colors ?? (input.type === 'scale' ? 'sides' : 'low_good');
	if (!CHECK_COLORS.includes(colors))
		throw new CheckError('invalid', `The colors must be one of: ${CHECK_COLORS.join(', ')}.`);
	const base = {
		name: text(input.name, 'name', MAX_CHECK_NAME_LENGTH),
		icon: input.icon as CheckIcon,
		type: input.type,
		question: text(input.question, 'question', MAX_CHECK_QUESTION_LENGTH),
		colors,
		enabled: input.enabled ?? true
	};
	if (input.type === 'choice') {
		const options = (Array.isArray(input.options) ? input.options : []).map(clean).filter(Boolean);
		if (options.length < MIN_CHECK_OPTIONS || options.length > MAX_CHECK_OPTIONS)
			throw new CheckError(
				'invalid',
				`A choice needs ${MIN_CHECK_OPTIONS} to ${MAX_CHECK_OPTIONS} options.`
			);
		if (options.some((option) => option.length > MAX_CHECK_OPTION_LENGTH))
			throw new CheckError(
				'invalid',
				`An option is longer than ${MAX_CHECK_OPTION_LENGTH} characters.`
			);
		if (new Set(options.map((o) => o.toLowerCase())).size < options.length)
			throw new CheckError('invalid', 'Two options are the same.');
		return { ...base, low: null, high: null, levels: null, options };
	}
	const yesno = input.type === 'yesno';
	const low = yesno ? clean(input.low) || 'No' : text(input.low, 'left end', MAX_CHECK_END_LENGTH);
	const high = yesno
		? clean(input.high) || 'Yes'
		: text(input.high, 'right end', MAX_CHECK_END_LENGTH);
	if (low.length > MAX_CHECK_END_LENGTH || high.length > MAX_CHECK_END_LENGTH)
		throw new CheckError('invalid', `An end is longer than ${MAX_CHECK_END_LENGTH} characters.`);
	let levels: number | null = null;
	if (!yesno) {
		levels = input.levels ?? DEFAULT_CHECK_LEVELS;
		if (!Number.isInteger(levels) || levels < MIN_CHECK_LEVELS || levels > MAX_CHECK_LEVELS)
			throw new CheckError(
				'invalid',
				`A scale has ${MIN_CHECK_LEVELS} to ${MAX_CHECK_LEVELS} levels.`
			);
	}
	return { ...base, low, high, levels, options: null };
}

/** A scale's levels in words, from its two ends: "Left", "Mostly left", "Balanced…", … */
export function scaleLevels(check: Pick<CheckSpec, 'low' | 'high' | 'levels'>): string[] {
	const n = check.levels ?? 2;
	const low = `“${check.low}”`;
	const high = `“${check.high}”`;
	return Array.from({ length: n }, (_, i) => {
		if (i === 0) return `Clearly ${low}`;
		if (i === n - 1) return `Clearly ${high}`;
		const position = i / (n - 1);
		if (Math.abs(position - 0.5) < 1e-9) return `Balanced between ${low} and ${high}`;
		const side = position < 0.5 ? low : high;
		const strength = Math.abs(position - 0.5) > 0.2 ? 'Mostly' : 'Leans to';
		return `${strength} ${side}`;
	});
}

type CheckRow = typeof checks.$inferSelect;

function toCheck(row: CheckRow): Check {
	return {
		id: row.id,
		name: row.name,
		icon: (CHECK_ICONS.includes(row.icon as CheckIcon)
			? row.icon
			: 'circle-question-mark') as CheckIcon,
		type: row.type,
		question: row.question,
		low: row.low,
		high: row.high,
		levels: row.levels,
		options: row.options,
		scaleLabels: row.type === 'scale' ? scaleLevels(row) : null,
		colors: row.colors,
		enabled: row.enabled,
		position: row.position,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

/** What a check asks, without how it looks. */
export function checkSpec(check: CheckSpec): CheckSpec {
	return {
		id: check.id,
		type: check.type,
		question: check.question,
		low: check.low,
		high: check.high,
		levels: check.levels,
		options: check.options
	};
}

/** The user's checks, in their order. */
export function listChecks(db: Db, userId: string): Check[] {
	return db
		.select()
		.from(checks)
		.where(eq(checks.userId, userId))
		.orderBy(asc(checks.position), asc(checks.createdAt))
		.all()
		.map(toCheck);
}

/** The checks the gate asks for the user: the ones turned on, in order. */
export function enabledCheckSpecs(db: Db, userId: string): CheckSpec[] {
	return listChecks(db, userId)
		.filter((check) => check.enabled)
		.map(checkSpec);
}

export function getCheck(db: Db, userId: string, id: string): Check {
	const row = db
		.select()
		.from(checks)
		.where(and(eq(checks.userId, userId), eq(checks.id, id)))
		.get();
	if (!row) throw new CheckError('not_found', 'No such check.');
	return toCheck(row);
}

export function createCheck(db: Db, userId: string, input: CheckInput): Check {
	const values = normalizeCheck(input);
	const id = db.transaction((tx) => {
		const n =
			tx
				.select({ n: sql<number>`count(*)` })
				.from(checks)
				.where(eq(checks.userId, userId))
				.get()?.n ?? 0;
		if (n >= MAX_CHECKS)
			throw new CheckError('too_many', `You can have up to ${MAX_CHECKS} checks.`);
		const last = tx
			.select({ position: max(checks.position) })
			.from(checks)
			.where(eq(checks.userId, userId))
			.get()?.position;
		return tx
			.insert(checks)
			.values({ ...values, userId, position: (last ?? -1) + 1 })
			.returning({ id: checks.id })
			.get().id;
	}, IMMEDIATE);
	return getCheck(db, userId, id);
}

/** Whether two versions of a check ask the same thing: if not, its answers no longer fit. */
function sameQuestion(a: Omit<CheckSpec, 'id'>, b: Omit<CheckSpec, 'id'>): boolean {
	return checkFingerprint(a) === checkFingerprint(b);
}

/**
 * Changes a check. A change to what it asks (type, question, ends, levels, options) drops its
 * answers: they answered another question. A new name, icon, colors or order keeps them.
 */
export function updateCheck(db: Db, userId: string, id: string, patch: CheckPatch): Check {
	const current = getCheck(db, userId, id);
	const merged: CheckInput = {
		name: patch.name ?? current.name,
		icon: patch.icon ?? current.icon,
		type: patch.type ?? current.type,
		question: patch.question ?? current.question,
		low: patch.low !== undefined ? patch.low : current.low,
		high: patch.high !== undefined ? patch.high : current.high,
		levels: patch.levels !== undefined ? patch.levels : current.levels,
		options: patch.options !== undefined ? patch.options : current.options,
		colors: patch.colors ?? current.colors,
		enabled: patch.enabled ?? current.enabled
	};
	// A new type brings its own defaults for what it doesn't use.
	if (patch.type && patch.type !== current.type) {
		if (patch.levels === undefined) merged.levels = null;
		if (patch.options === undefined) merged.options = null;
		if (patch.colors === undefined) merged.colors = undefined;
		if (current.type === 'choice') {
			if (patch.low === undefined) merged.low = null;
			if (patch.high === undefined) merged.high = null;
		}
	}
	const values = normalizeCheck(merged);
	if (patch.position !== undefined && (!Number.isInteger(patch.position) || patch.position < 0))
		throw new CheckError('invalid', 'The position must be a whole number, 0 or more.');
	db.transaction((tx) => {
		tx.update(checks)
			.set({ ...values, ...(patch.position !== undefined ? { position: patch.position } : {}) })
			.where(and(eq(checks.userId, userId), eq(checks.id, id)))
			.run();
		if (!sameQuestion(current, values))
			tx.delete(checkAnswers)
				.where(and(eq(checkAnswers.userId, userId), eq(checkAnswers.checkId, id)))
				.run();
	}, IMMEDIATE);
	return getCheck(db, userId, id);
}

/** Deletes a check with its answers. */
export function deleteCheck(db: Db, userId: string, id: string): void {
	const deleted = db
		.delete(checks)
		.where(and(eq(checks.userId, userId), eq(checks.id, id)))
		.returning({ id: checks.id })
		.all();
	if (!deleted.length) throw new CheckError('not_found', 'No such check.');
}

/**
 * Stores the answers for one user's item. Runs again harmlessly: it overwrites. An answer to a
 * check that was deleted or changed since it was asked is dropped: it answered another question.
 */
export function storeCheckAnswers(
	db: Pick<Db, 'select' | 'insert'>,
	userId: string,
	itemId: string,
	model: string,
	results: readonly CheckResult[],
	now: Date
) {
	if (!results.length) return;
	const current = new Map(
		db
			.select()
			.from(checks)
			.where(
				and(
					eq(checks.userId, userId),
					inArray(
						checks.id,
						results.map((r) => r.checkId)
					)
				)
			)
			.all()
			.map((row) => [row.id, checkFingerprint(row)])
	);
	for (const { asked, ...answer } of results) {
		if (current.get(answer.checkId) !== asked) continue;
		db.insert(checkAnswers)
			.values({ userId, itemId, ...answer, model, checkedAt: now })
			.onConflictDoUpdate({
				target: [checkAnswers.userId, checkAnswers.itemId, checkAnswers.checkId],
				set: {
					applies: answer.applies,
					value: answer.value,
					choice: answer.choice,
					model,
					checkedAt: now
				}
			})
			.run();
	}
}

/** The user's answers for these items, by item. Answers of turned-off checks are left out. */
export function checkAnswersFor(
	db: Db,
	userId: string,
	itemIds: readonly string[]
): Map<string, CheckAnswer[]> {
	const byItem = new Map<string, CheckAnswer[]>();
	for (let i = 0; i < itemIds.length; i += 500) {
		const rows = db
			.select({
				itemId: checkAnswers.itemId,
				checkId: checkAnswers.checkId,
				applies: checkAnswers.applies,
				value: checkAnswers.value,
				choice: checkAnswers.choice
			})
			.from(checkAnswers)
			.innerJoin(checks, eq(checks.id, checkAnswers.checkId))
			.where(
				and(
					eq(checkAnswers.userId, userId),
					eq(checks.enabled, true),
					inArray(checkAnswers.itemId, itemIds.slice(i, i + 500))
				)
			)
			.orderBy(asc(checks.position))
			.all();
		for (const { itemId, ...answer } of rows)
			byItem.set(itemId, [...(byItem.get(itemId) ?? []), answer]);
	}
	return byItem;
}

/** Whether the answer shows on the card: the check applies to the item. */
export function answerApplies(answer: Pick<CheckAnswer, 'applies'>): boolean {
	return answer.applies === null || answer.applies >= CHECK_APPLIES_THRESHOLD;
}
