// A user's notification settings (SI-583), in user_settings.preferences under `notifications`.
// Everything is off until the user turns it on. docs/notifications.md
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { userSettings } from '../db/schema.ts';

export interface NotificationSettings {
	/** The unread count on the installed app's icon, on every device that can show one. */
	badge: boolean;
	/** Push only for items of sources marked "Notify me". Off: every source's items. */
	onlyChosenSources: boolean;
	/** Push only for items with at least this Signal, 0–1. Null: any. Items without scores fail it. */
	minSignal: number | null;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
	badge: false,
	onlyChosenSources: false,
	minSignal: null
};

const KEY = 'notifications';

export function notificationSettings(db: Db, userId: string): NotificationSettings {
	const row = db
		.select({ preferences: userSettings.preferences })
		.from(userSettings)
		.where(eq(userSettings.userId, userId))
		.get();
	const stored = (row?.preferences?.[KEY] ?? {}) as Partial<
		Record<keyof NotificationSettings, unknown>
	>;
	const minSignal = stored.minSignal;
	return {
		badge: stored.badge === true,
		onlyChosenSources: stored.onlyChosenSources === true,
		minSignal: typeof minSignal === 'number' && minSignal > 0 && minSignal <= 1 ? minSignal : null
	};
}

/** Merges the given settings into the stored ones; unsent ones stay. */
export function updateNotificationSettings(
	db: Db,
	userId: string,
	patch: Partial<NotificationSettings>
): NotificationSettings {
	const next = { ...notificationSettings(db, userId), ...patch };
	const value = { [KEY]: next };
	db.insert(userSettings)
		.values({ userId, preferences: value })
		.onConflictDoUpdate({
			target: userSettings.userId,
			// json_set replaces this one key and keeps the other preferences. A null minSignal stays
			// null rather than being dropped, as json_patch would.
			set: {
				preferences: sql`json_set(${userSettings.preferences}, '$.notifications', json(${JSON.stringify(next)}))`
			}
		})
		.run();
	return notificationSettings(db, userId);
}
