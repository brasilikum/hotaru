import { DiscoveryError, getSubscription, refreshOnce, runtime, setRecipe } from '@hotaru/core';
import { setRecipeRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/**
 * Gives a web page the user follows a new recipe (SI-556), for them alone (SI-572), and fetches
 * the page with it right away. The fetch's result says whether the recipe works; a broken one
 * stays flagged. 404 for a subscription that isn't the user's or isn't a web page, 422 for a
 * recipe that won't do or one the user follows the page with already.
 */
export const PUT: RequestHandler = async ({ params, request, locals }) => {
	const { recipe } = await readBody(request, setRecipeRequest);
	const { db } = runtime();
	const userId = locals.user!.id;
	let set;
	try {
		set = setRecipe(db, userId, params.id, recipe);
	} catch (e) {
		if (e instanceof DiscoveryError) error(422, e.message);
		throw e;
	}
	if (!set) error(404, 'You don’t follow a web page with that id.');
	const refresh = await refreshOnce(db, set.sourceId);
	return json({ subscription: getSubscription(db, userId, params.id), refresh });
};
