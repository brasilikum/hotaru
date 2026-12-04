import { runtime, storiesOverview } from '@hotaru/core';
import type { StoriesResponse } from '@hotaru/sdk';
import type { PageServerLoad } from './$types';

/** The stories you follow, and the week's stories by day (SI-553). docs/stories.md */
export const load: PageServerLoad = ({ locals }) => ({
	overview: JSON.parse(
		JSON.stringify(storiesOverview(runtime().db, locals.user!.id, new Date()))
	) as StoriesResponse
});
