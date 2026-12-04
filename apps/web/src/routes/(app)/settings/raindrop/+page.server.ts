import { raindropChoices, raindropConnection, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** The connection and its collections. Changes go through /api/v1/integrations/raindrop. */
export const load: PageServerLoad = async ({ locals }) => {
	const { db } = runtime();
	const connection = raindropConnection(db, locals.user!.id);
	const choices = connection ? await raindropChoices(db, locals.user!.id) : null;
	return {
		connection,
		collections: choices?.ok ? choices.collections : [],
		choicesError: choices && !choices.ok ? choices.message : null
	};
};
