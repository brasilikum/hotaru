import { listSubscriptions, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** The sources for the source filter. Results load in the browser, from /api/v1/search. */
export const load: PageServerLoad = ({ locals }) => ({
	sources: listSubscriptions(runtime().db, locals.user!.id)
		.map((s) => ({ id: s.sourceId, title: s.title }))
		.sort((a, b) => a.title.localeCompare(b.title))
});
