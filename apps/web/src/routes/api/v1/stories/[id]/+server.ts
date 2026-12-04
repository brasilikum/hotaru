import { followStory, markStorySeen, runtime, storyTimeline } from '@hotaru/core';
import { storyPatchRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

const missing = 'That story isn’t in your stream.';

/** A story's items you can see, oldest first, and their sources (SI-553). Changes nothing. */
export const GET: RequestHandler = ({ params, locals }) => {
	const story = storyTimeline(runtime().db, locals.user!.id, params.id);
	if (!story) error(404, missing);
	return json(story);
};

/**
 * Follows the story or stops, or records that you looked at it (SI-553). `seen` on a story you
 * don't follow changes nothing.
 */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const patch = await readBody(request, storyPatchRequest);
	const { db } = runtime();
	const userId = locals.user!.id;
	const now = new Date();
	if (patch.following !== undefined && !followStory(db, userId, params.id, patch.following, now))
		error(404, missing);
	const following = patch.seen
		? markStorySeen(db, userId, params.id, now)
		: (patch.following as boolean);
	return json({ following });
};
