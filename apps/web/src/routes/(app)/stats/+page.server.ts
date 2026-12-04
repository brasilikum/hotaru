import { runtime, statsOverview } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/**
 * Your information diet over the last 30 days (SI-555). docs/stats.md. The clean-up of dead
 * sources goes through /api/v1/subscriptions/unsubscribe-dead, from the page.
 */
export const load: PageServerLoad = ({ locals }) => ({
	stats: statsOverview(runtime().db, locals.user!.id, new Date())
});
