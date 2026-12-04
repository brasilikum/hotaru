import { forwardConnection, raindropConnection, recentForwards, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** The connection, its routing and the latest sends. Changes go through the API. */
export const load: PageServerLoad = ({ locals }) => {
	const { db } = runtime();
	const userId = locals.user!.id;
	return {
		connection: forwardConnection(db, userId, 'readwise'),
		raindropConnected: raindropConnection(db, userId) !== null,
		recent: recentForwards(db, userId, 'readwise')
	};
};
