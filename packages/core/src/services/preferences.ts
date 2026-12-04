import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { userSettings, type VideoKind } from '../db/schema.ts';

/**
 * Account-wide reading preferences, stored in user_settings.preferences. Settings that belong to
 * one device (text size, firefly motion) live in the browser instead.
 */
export interface ReadingPreferences {
	/** When an item counts as read: when it is opened, or when it scrolls past the top. */
	markReadOn: 'open' | 'scroll';
	/** Leave YouTube Shorts out of the stream (SI-526). */
	hideShorts: boolean;
	/** Leave YouTube live streams (running, upcoming, past) out of the stream (SI-526). */
	hideLive: boolean;
	/** How dates are written: the browser's locale, or a fixed European, US or ISO format. */
	dateFormat: DateFormat;
}

export const MARK_READ_ON = ['open', 'scroll'] as const;

/** auto follows the browser's language. The others are fixed, whatever the language. */
export const DATE_FORMATS = ['auto', 'eu', 'us', 'iso'] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export const DEFAULT_READING_PREFERENCES: ReadingPreferences = {
	markReadOn: 'open',
	hideShorts: false,
	hideLive: false,
	dateFormat: 'auto'
};

export function readingPreferences(db: Db, userId: string): ReadingPreferences {
	const row = db
		.select({ preferences: userSettings.preferences })
		.from(userSettings)
		.where(eq(userSettings.userId, userId))
		.get();
	const stored = row?.preferences ?? {};
	const flag = (key: 'hideShorts' | 'hideLive') =>
		typeof stored[key] === 'boolean' ? (stored[key] as boolean) : DEFAULT_READING_PREFERENCES[key];
	return {
		markReadOn: MARK_READ_ON.includes(stored.markReadOn as ReadingPreferences['markReadOn'])
			? (stored.markReadOn as ReadingPreferences['markReadOn'])
			: DEFAULT_READING_PREFERENCES.markReadOn,
		hideShorts: flag('hideShorts'),
		hideLive: flag('hideLive'),
		dateFormat: DATE_FORMATS.includes(stored.dateFormat as DateFormat)
			? (stored.dateFormat as DateFormat)
			: DEFAULT_READING_PREFERENCES.dateFormat
	};
}

/** The kinds of video the user chose not to see in their stream. */
export function hiddenVideoKinds(preferences: ReadingPreferences): VideoKind[] {
	const kinds: VideoKind[] = [];
	if (preferences.hideShorts) kinds.push('short');
	if (preferences.hideLive) kinds.push('live');
	return kinds;
}

/** Merges the given preferences into the user's stored ones. */
export function updateReadingPreferences(
	db: Db,
	userId: string,
	patch: Partial<ReadingPreferences>
): ReadingPreferences {
	const next = { ...readingPreferences(db, userId), ...patch };
	db.insert(userSettings)
		.values({ userId, preferences: next })
		.onConflictDoUpdate({
			target: userSettings.userId,
			// json_patch keeps keys this function doesn't know about.
			set: { preferences: sql`json_patch(${userSettings.preferences}, ${JSON.stringify(next)})` }
		})
		.run();
	return readingPreferences(db, userId);
}
