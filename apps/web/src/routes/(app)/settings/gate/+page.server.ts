import {
	MAX_GATE_THRESHOLD,
	MAX_INTERESTS,
	MAX_INTERESTS_TEXT,
	MIN_GATE_THRESHOLD,
	runtime
} from '@hotaru/core';
import { gateOverview } from '#lib/server/gate.ts';
import type { PageServerLoad } from './$types';

/**
 * The AI gate's settings (SI-539): what you read about, and how strict it is. Saved through
 * /api/v1/gate, from the page.
 */
export const load: PageServerLoad = ({ locals }) => ({
	gate: gateOverview(runtime().db, locals.user!.id),
	minPercent: Math.round(MIN_GATE_THRESHOLD * 100),
	maxPercent: Math.round(MAX_GATE_THRESHOLD * 100),
	maxInterests: MAX_INTERESTS,
	maxInterestsText: MAX_INTERESTS_TEXT
});
