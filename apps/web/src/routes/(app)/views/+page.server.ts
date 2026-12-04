import { listSavedViews, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** Your pinned views (SI-548), newest first. */
export const load: PageServerLoad = ({ locals }) => ({
	views: listSavedViews(runtime().db, locals.user!.id).map((v) => ({
		id: v.id,
		title: v.title,
		blocks: v.spec?.blocks.map((b) => b.type) ?? [],
		valid: v.spec !== null,
		createdAt: v.createdAt
	}))
});
