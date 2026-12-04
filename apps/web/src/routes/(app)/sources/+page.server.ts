import { listSubscriptions, listTags, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** Changes go through the API from the page: /api/v1/subscriptions and /api/v1/sources (SI-558). */
export const load: PageServerLoad = ({ locals }) => {
	const { db } = runtime();
	return {
		subscriptions: listSubscriptions(db, locals.user!.id),
		tags: listTags(db, locals.user!.id)
	};
};
