import {
	BudgetExceededError,
	canUseAi,
	CheckError,
	NoModelKeyError,
	previewCheck,
	runtime
} from '@hotaru/core';
import { createCheckRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { noModelKey } from '#lib/server/ai-access.ts';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/**
 * Asks jev a draft check about your 10 newest items, the way the gate will ask it, and saves
 * nothing (SI-567). Paid: about $0.0006. 402 over the monthly AI budget, 403 without the right to
 * use AI (no admin, no key of your own: SI-578), 422 for a draft that
 * can't be asked, 429 after 50 previews in 24 hours, 503 while the pipeline isn't running.
 * docs/checks.md
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const input = await readBody(request, createCheckRequest);
	const { db, pipeline } = runtime();
	if (!pipeline) error(503, 'Previews need the pipeline, which is turned off.');
	if (!canUseAi(db, locals.user!.id)) return noModelKey();
	try {
		return json(await previewCheck(db, pipeline.ai, locals.user!.id, input));
	} catch (e) {
		if (e instanceof CheckError)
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
