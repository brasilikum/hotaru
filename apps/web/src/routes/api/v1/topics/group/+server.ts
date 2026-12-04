import {
	BudgetExceededError,
	canUseAi,
	groupTopics,
	NoModelKeyError,
	listTopics,
	runtime,
	TopicError,
	topicsStatus
} from '@hotaru/core';
import { groupTopicsRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { noModelKey } from '#lib/server/ai-access.ts';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

// Groupings running, per user: a second request (another tab) waits for the first instead of
// paying for its own.
const running = new Map<string, Promise<number>>();

/**
 * Groups your keywords into topics with one AI call (SI-552), an estimated $0.002, and answers with
 * the topics. With `ifDue`, only when they're due (never grouped, or new keywords waiting for a
 * day); otherwise `grouped` is false and nothing is paid, also for someone who may not use AI
 * (SI-578). 402 over the monthly AI budget, 403 without the right to use AI (no admin, no key of
 * your own), 422
 * with fewer than 5 keywords on items, 429 after 10 groupings in 24 hours, 503 while the
 * pipeline isn't running. docs/topics.md
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { ifDue } = await readBody(request, groupTopicsRequest);
	const { db, pipeline } = runtime();
	const userId = locals.user!.id;
	const answer = (grouped: boolean, costUsd: number) =>
		json({ topics: listTopics(db, userId), status: topicsStatus(db, userId), grouped, costUsd });
	const mayUseAi = canUseAi(db, userId);
	if (ifDue && (!mayUseAi || !topicsStatus(db, userId).due)) return answer(false, 0);
	if (!pipeline) error(503, 'Grouping needs the pipeline, which is turned off.');
	if (!mayUseAi) return noModelKey();
	try {
		let run = running.get(userId);
		if (!run) {
			run = groupTopics(db, pipeline.ai, userId)
				.then((result) => result.costUsd)
				.finally(() => running.delete(userId));
			running.set(userId, run);
		}
		return answer(true, await run);
	} catch (e) {
		if (e instanceof TopicError)
			return json(
				{ error: e.kind, message: e.message },
				{ status: e.kind === 'too_many' ? 429 : 422 }
			);
		if (e instanceof NoModelKeyError) return noModelKey();
		if (e instanceof BudgetExceededError)
			return json({ error: 'budget', message: e.message }, { status: 402 });
		throw e;
	}
};
