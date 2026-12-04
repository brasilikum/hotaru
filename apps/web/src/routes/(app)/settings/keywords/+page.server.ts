import { listKeywords, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** The user's keywords (SI-537). Changes go through /api/v1/keywords, from the page. */
export const load: PageServerLoad = ({ locals }) => ({
	keywords: listKeywords(runtime().db, locals.user!.id)
});
