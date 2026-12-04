import { raindropChoices, runtime } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** The Raindrop collections and tags to save with. 409 when not connected. */
export const GET: RequestHandler = async ({ locals }) => {
	const result = await raindropChoices(runtime().db, locals.user!.id);
	if (!result.ok) error(result.reason === 'not_connected' ? 409 : 502, result.message);
	return json({ collections: result.collections, tags: result.tags });
};
