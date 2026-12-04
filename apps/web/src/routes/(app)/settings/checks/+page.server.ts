import { checkCosts, listChecks, MAX_CHECKS, runtime } from '@hotaru/core';
import type { Check } from '@hotaru/sdk';
import type { PageServerLoad } from './$types';

/**
 * Your own checks (SI-567): questions jev answers for every item, shown as colored icons on the
 * cards. Changes go through /api/v1/checks, from the page. docs/checks.md
 */
export const load: PageServerLoad = ({ locals }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	return {
		checks: JSON.parse(JSON.stringify(listChecks(db, userId))) as Check[],
		costs: checkCosts(db, userId, new Date()),
		max: MAX_CHECKS
	};
};
