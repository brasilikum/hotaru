import { listSubscriptions, listTagCounts, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** Changes go through /api/v1/tags, from the page (SI-558). */
export const load: PageServerLoad = ({ locals }) => {
	const { db } = runtime();
	return {
		tags: listTagCounts(db, locals.user!.id),
		// For picking the sources of a new tag.
		subscriptions: listSubscriptions(db, locals.user!.id).map((s) => ({
			id: s.id,
			title: s.title,
			url: s.url,
			tags: s.tags
		}))
	};
};
