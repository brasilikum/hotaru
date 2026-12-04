import {
	BudgetExceededError,
	canUseAi,
	getItem,
	NoModelKeyError,
	researchItem,
	ResearchError,
	runtime
} from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import { noModelKey } from '#lib/server/ai-access.ts';
import type { RequestHandler } from './$types';

/**
 * Checks the item's claims against the other items of its story now (SI-551), and answers with
 * the item and its `claimCheck`. Reads only the feeds you follow and moves only your rank. Takes up
 * to a minute. 402 over the monthly AI budget, 403 without the right to use AI (no admin, no key
 * of your own: SI-578), 429 after 20 checks in 24 hours, 503 while the
 * pipeline isn't running. docs/research.md
 */
export const POST: RequestHandler = async ({ params, locals }) => {
	const { db, pipeline } = runtime();
	const userId = locals.user!.id;
	// Someone else's item is a 404, whether or not the pipeline runs.
	if (!getItem(db, userId, params.id)) error(404, 'That item isn’t in your stream.');
	if (!pipeline) error(503, 'Claim checks need the pipeline, which is turned off.');
	if (!canUseAi(db, userId)) return noModelKey();
	try {
		await researchItem(db, pipeline.ai, userId, params.id);
	} catch (e) {
		if (e instanceof ResearchError) error(e.kind === 'limit' ? 429 : 404, e.message);
		if (e instanceof NoModelKeyError) return noModelKey();
		if (e instanceof BudgetExceededError)
			return json({ error: 'budget', message: e.message }, { status: 402 });
		throw e;
	}
	return json(getItem(db, userId, params.id));
};
