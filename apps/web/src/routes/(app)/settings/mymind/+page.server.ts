import {
	forwardConnection,
	mymindSpaceChoices,
	raindropConnection,
	recentForwards,
	runtime
} from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** The connection, its routing, the spaces and the latest sends. Changes go through the API. */
export const load: PageServerLoad = async ({ locals }) => {
	const { db } = runtime();
	const userId = locals.user!.id;
	const connection = forwardConnection(db, userId, 'mymind');
	const spaces = connection ? await mymindSpaceChoices(db, userId) : null;
	return {
		connection,
		raindropConnected: raindropConnection(db, userId) !== null,
		spaces: spaces?.ok ? spaces.spaces : [],
		spacesError: spaces && !spaces.ok ? spaces.message : null,
		recent: recentForwards(db, userId, 'mymind')
	};
};
