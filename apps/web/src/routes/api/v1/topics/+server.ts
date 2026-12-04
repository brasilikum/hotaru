import { listTopics, runtime, topicsStatus } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * Your topics (SI-552): the AI's groups of your keywords, the most items first, each with its
 * keywords. `status.due` says the keywords should be grouped now. docs/topics.md
 */
export const GET: RequestHandler = ({ locals }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	return json({ topics: listTopics(db, userId), status: topicsStatus(db, userId) });
};
