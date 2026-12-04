import { refreshForUser, runtime } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** "Refresh now": fetches a source the user follows right away and returns the result. */
export const POST: RequestHandler = async ({ params, locals }) => {
	const result = await refreshForUser(runtime().db, locals.user!.id, params.id);
	if (!result) error(404, 'You don’t follow that source.');
	return json(result);
};
