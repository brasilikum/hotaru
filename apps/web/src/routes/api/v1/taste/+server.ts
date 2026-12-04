import { runtime, tasteOverview } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * The feedback loop (SI-546): the last taste reviews, open proposals, the change log, and the
 * agreement rate between the AI and your labels, overall and per week. docs/feedback.md
 */
export const GET: RequestHandler = ({ locals }) =>
	json(tasteOverview(runtime().db, locals.user!.id));
