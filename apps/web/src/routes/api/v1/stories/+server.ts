import { runtime, storiesOverview } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** The stories you follow, and the week's stories of two sources or more by day (SI-553). */
export const GET: RequestHandler = ({ locals }) =>
	json(storiesOverview(runtime().db, locals.user!.id, new Date()));
