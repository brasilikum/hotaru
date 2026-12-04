import { feedToken, runtime, starredCount } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** The starred feed (SI-529). Turned on, renewed and off through /api/v1/feeds/starred. */
export const load: PageServerLoad = ({ locals }) => {
	const db = runtime().db;
	return {
		feed: feedToken(db, locals.user!.id, 'starred'),
		starredCount: starredCount(db, locals.user!.id)
	};
};
