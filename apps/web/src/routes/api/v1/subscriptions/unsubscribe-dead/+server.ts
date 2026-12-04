import { runtime, unsubscribeDead } from '@hotaru/core';
import { unsubscribeDeadRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/**
 * Stops following those of the given sources that are dead (SI-555): the stats dashboard's
 * clean-up. Sources that aren't yours or aren't dead stay. Starred items stay.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { subscriptionIds } = await readBody(request, unsubscribeDeadRequest);
	return json({ removed: unsubscribeDead(runtime().db, locals.user!.id, subscriptionIds) });
};
