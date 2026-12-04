import { costOverview, runtime } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Your AI spend today, this month, by stage and by model, and your budget (SI-534). */
export const GET: RequestHandler = ({ locals }) =>
	json(costOverview(runtime().db, locals.user!.id, new Date()));
