import {
	BudgetExceededError,
	canUseAi,
	NoModelKeyError,
	RecipeError,
	runtime,
	suggestRecipe
} from '@hotaru/core';
import { suggestRecipeRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { noModelKey } from '#lib/server/ai-access.ts';
import { readBody } from '#lib/server/body.ts';
import { explainSourceError } from '#lib/server/sources.ts';
import type { RequestHandler } from './$types';

/**
 * Proposes a recipe for a web page without a feed (SI-556): one or two AI calls, about $0.003,
 * and what the recipe finds on the page now. Nothing is followed. 402 over the monthly AI
 * budget, 403 without the right to use AI (no admin, no key of your own: SI-578), 422 when the page fails or isn't one, 429 after too many recipes in 24 hours, 503
 * while the pipeline isn't running. docs/source-types.md#web-pages
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { url } = await readBody(request, suggestRecipeRequest);
	const { db, pipeline } = runtime();
	if (!pipeline) error(503, 'Making a recipe needs the pipeline, which is turned off.');
	if (!canUseAi(db, locals.user!.id)) return noModelKey();
	try {
		return json(await suggestRecipe(db, pipeline.ai, locals.user!.id, url));
	} catch (e) {
		if (e instanceof RecipeError)
			return json(
				{ error: e.kind, message: e.message },
				{ status: e.kind === 'too_many' ? 429 : 422 }
			);
		if (e instanceof NoModelKeyError) return noModelKey();
		if (e instanceof BudgetExceededError)
			return json({ error: 'budget', message: e.message }, { status: 402 });
		const message = explainSourceError(e);
		if (message) error(422, message);
		throw e;
	}
};
