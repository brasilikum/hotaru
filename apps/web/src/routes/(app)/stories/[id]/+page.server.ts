import { runtime, storyTimeline } from '@hotaru/core';
import type { StoryResponse } from '@hotaru/sdk';
import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/**
 * A story's timeline (SI-553). No side effects here: hovering a link preloads this load, so the
 * page records that you looked at the story once it is shown (+page.svelte). docs/stories.md
 */
export const load: PageServerLoad = ({ params, locals }) => {
	const story = storyTimeline(runtime().db, locals.user!.id, params.id);
	if (!story) error(404, 'That story isn’t in your stream.');
	return { story: JSON.parse(JSON.stringify(story)) as StoryResponse };
};
