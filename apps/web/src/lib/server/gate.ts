import {
	DEFAULT_GATE_THRESHOLD,
	filteredCount,
	gateSettings,
	readerInterests,
	type Db
} from '@hotaru/core';
import type { GateSettingsResponse } from '@hotaru/sdk';

/** The gate settings with what they amount to (SI-539): the API's answer and the page's data. */
export function gateOverview(db: Db, userId: string): GateSettingsResponse {
	const settings = gateSettings(db, userId);
	return {
		...settings,
		readerInterests: readerInterests(db, userId, settings),
		defaultThreshold: DEFAULT_GATE_THRESHOLD,
		filteredCount: filteredCount(db, userId)
	};
}
