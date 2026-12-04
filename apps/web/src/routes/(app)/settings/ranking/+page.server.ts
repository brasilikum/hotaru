import { DEFAULT_RANKING_SETTINGS, HALF_LIVES, rankingSettings, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/**
 * How the For you order ranks (SI-542): a factor per part, and freshness's half-life. Saved
 * through /api/v1/ranking, from the page.
 */
export const load: PageServerLoad = ({ locals }) => ({
	ranking: rankingSettings(runtime().db, locals.user!.id),
	defaults: DEFAULT_RANKING_SETTINGS,
	halfLives: [...HALF_LIVES] as number[]
});
