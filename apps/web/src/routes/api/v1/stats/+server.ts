import { runtime, statsOverview } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Your last 30 days: sources, reading, topics, fetches, the pipeline and AI spend (SI-555). */
export const GET: RequestHandler = ({ locals }) =>
	json(statsOverview(runtime().db, locals.user!.id, new Date()));
