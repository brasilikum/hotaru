import { runtime, runTasteReview } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Reviews the feedback since the last review now, also within the day. Null: nothing new. */
export const POST: RequestHandler = ({ locals }) =>
	json({ review: runTasteReview(runtime().db, locals.user!.id, { force: true }) });
