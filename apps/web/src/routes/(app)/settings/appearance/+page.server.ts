import { readingPreferences, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** Reading preferences for the account. Saved through /api/v1/me/preferences, from the page. */
export const load: PageServerLoad = ({ locals }) => ({
	reading: readingPreferences(runtime().db, locals.user!.id)
});
