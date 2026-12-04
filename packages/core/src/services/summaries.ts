// AI summaries (SI-536): the language setting, what the summarize stage reads of an item, and
// the summaries it stores. The stage that calls the model is pipeline/stages/summarize.ts.
// docs/summaries.md
import { and, eq, inArray, ne, or, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { htmlToText } from '../feeds/normalize.ts';
import { itemSummaries, items, sources, userItems, userSettings } from '../db/schema.ts';

/**
 * The languages a summary can be written in, by ISO 639-1 code, with their English names for
 * the prompt. `original` keeps the item's own language.
 */
export const SUMMARY_LANGUAGES = {
	original: 'the item’s own language',
	en: 'English',
	de: 'German',
	fr: 'French',
	es: 'Spanish',
	it: 'Italian',
	pt: 'Portuguese',
	nl: 'Dutch',
	sv: 'Swedish',
	pl: 'Polish',
	ja: 'Japanese',
	zh: 'Chinese',
	ko: 'Korean'
} as const;
export type SummaryLanguage = keyof typeof SUMMARY_LANGUAGES;

/** English for everything, as decided in SI-514. */
export const DEFAULT_SUMMARY_LANGUAGE: SummaryLanguage = 'en';

export const isSummaryLanguage = (value: unknown): value is SummaryLanguage =>
	typeof value === 'string' && Object.hasOwn(SUMMARY_LANGUAGES, value);

export interface SummarySettings {
	/** The language summaries are written in. Titles and the item itself stay as they are. */
	language: SummaryLanguage;
}

/** The user's summary settings, from user_settings.preferences.summaries. */
export function summarySettings(db: Db, userId: string): SummarySettings {
	const row = db
		.select({ preferences: userSettings.preferences })
		.from(userSettings)
		.where(eq(userSettings.userId, userId))
		.get();
	const stored = (row?.preferences?.summaries ?? {}) as { language?: unknown };
	return {
		language: isSummaryLanguage(stored.language) ? stored.language : DEFAULT_SUMMARY_LANGUAGE
	};
}

/**
 * Stores the user's summary settings. A new language applies to items summarized from now on;
 * until then, the stream shows the summary it has in another language.
 */
export function updateSummarySettings(
	db: Db,
	userId: string,
	patch: Partial<SummarySettings>
): SummarySettings {
	const next: SummarySettings = {
		language: isSummaryLanguage(patch.language)
			? patch.language
			: summarySettings(db, userId).language
	};
	db.insert(userSettings)
		.values({ userId, preferences: { summaries: next } })
		.onConflictDoUpdate({
			target: userSettings.userId,
			// json_patch keeps the other preferences.
			set: {
				preferences: sql`json_patch(${userSettings.preferences}, ${JSON.stringify({ summaries: next })})`
			}
		})
		.run();
	return summarySettings(db, userId);
}

/**
 * Text shorter than this isn't summarized: a teaser or a bare link says no more than its title
 * and excerpt, and the call would be wasted (SI-514: "don't summarize those at all").
 */
export const MIN_SUMMARY_TEXT_CHARS = 400;

/** How much of the item's text the model reads: about 2,500 tokens. */
export const SUMMARY_TEXT_CHARS = 10_000;

/** What the summarize stage reads of an item. */
export interface SummaryItem {
	title: string;
	sourceTitle: string;
	/** The extracted text, or the feed's text when the extract stage stored none. */
	text: string;
	isVideo: boolean;
	/** Whether the text is a video's transcript. A video's description is mostly links. */
	hasTranscript: boolean;
}

export function summaryItem(db: Db, itemId: string): SummaryItem | undefined {
	const row = db
		.select({
			title: items.title,
			sourceTitle: sql<string>`coalesce(${sources.title}, ${sources.url})`,
			text: items.text,
			textSource: items.textSource,
			content: items.content,
			excerpt: items.excerpt,
			videoKind: items.videoKind,
			sourceType: sources.type
		})
		.from(items)
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.where(eq(items.id, itemId))
		.get();
	if (!row) return undefined;
	return {
		title: row.title,
		sourceTitle: row.sourceTitle,
		text: (row.text ?? (htmlToText(row.content) || htmlToText(row.excerpt))).trim(),
		isVideo: row.videoKind !== null || row.sourceType === 'youtube',
		hasTranscript: row.textSource === 'transcript'
	};
}

/**
 * The item's users who should get a summary, with the language each reads: those whose gate
 * didn't filter it out. An item the gate hasn't judged (the gate is off) is in the stream, so it
 * gets one.
 */
export function summaryReaders(
	db: Db,
	itemId: string,
	userIds: string[]
): { userId: string; language: SummaryLanguage }[] {
	if (!userIds.length) return [];
	return db
		.select({ userId: userItems.userId })
		.from(userItems)
		.where(
			and(
				eq(userItems.itemId, itemId),
				inArray(userItems.userId, userIds),
				or(isNull(userItems.gate), ne(userItems.gate, 'filtered'))
			)
		)
		.all()
		.map(({ userId }) => ({ userId, language: summarySettings(db, userId).language }));
}

/** A summary as the model returned it, checked. Plain JSON, for once(). */
export type Summary = {
	model: string;
	summary: string;
	keyPoints: string[];
	originalLanguage: string | null;
};

/** Stores an item's summary in one language. Runs again harmlessly: it overwrites. */
export function storeSummary(
	db: Db,
	itemId: string,
	language: SummaryLanguage,
	summary: Summary,
	now: Date
) {
	const values = {
		summary: summary.summary,
		keyPoints: summary.keyPoints,
		originalLanguage: summary.originalLanguage,
		model: summary.model,
		createdAt: now
	};
	db.insert(itemSummaries)
		.values({ itemId, language, ...values })
		.onConflictDoUpdate({ target: [itemSummaries.itemId, itemSummaries.language], set: values })
		.run();
}

/**
 * The language the user reads summaries in, for a query on user_items. Mirrors
 * summarySettings(), in SQL.
 */
const readerLanguage = sql`coalesce((select json_extract(${userSettings.preferences}, '$.summaries.language') from ${userSettings} where ${userSettings.userId} = ${userItems.userId}), ${DEFAULT_SUMMARY_LANGUAGE})`;

/**
 * The summary of a user's item, for the stream's columns: the one in their language, or else one
 * in another (they changed the language after it was written). Null: no summary. Two primary-key
 * lookups and no sort, so the stream still reads from its index alone.
 */
export const summaryColumn = sql<string | null>`coalesce(
	(select ${itemSummaries.summary} from ${itemSummaries} where ${itemSummaries.itemId} = ${userItems.itemId} and ${itemSummaries.language} = ${readerLanguage}),
	(select ${itemSummaries.summary} from ${itemSummaries} where ${itemSummaries.itemId} = ${userItems.itemId} limit 1)
)`;

/** An item's summary for the reader view, chosen like summaryColumn. */
export interface ItemSummary {
	summary: string;
	keyPoints: string[];
	/** The language it's written in: a code, or `original`. */
	language: string;
	originalLanguage: string | null;
	model: string;
}

export function itemSummary(db: Db, userId: string, itemId: string): ItemSummary | null {
	const { language } = summarySettings(db, userId);
	return (
		db
			.select({
				summary: itemSummaries.summary,
				keyPoints: itemSummaries.keyPoints,
				language: itemSummaries.language,
				originalLanguage: itemSummaries.originalLanguage,
				model: itemSummaries.model
			})
			.from(itemSummaries)
			.where(eq(itemSummaries.itemId, itemId))
			.orderBy(
				sql`${itemSummaries.language} = ${language} desc`,
				sql`${itemSummaries.createdAt} desc`
			)
			.limit(1)
			.get() ?? null
	);
}
