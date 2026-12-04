import { getItem, loadFullArticle, runtime, sharedPool } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * Replaces the item's teaser with the full article from its page (SI-568), and answers with the
 * item. 422 with the reason when the page has no article to load (paywall, consent page…).
 */
export const POST: RequestHandler = async ({ params, locals }) => {
	const { db } = runtime();
	const userId = locals.user!.id;
	const result = await loadFullArticle(db, userId, params.id, { pool: sharedPool() });
	if (!result.ok) {
		if (result.reason === 'not_found') error(404, result.message);
		return json({ error: 'no_article', message: result.message }, { status: 422 });
	}
	return json(getItem(db, userId, params.id));
};
