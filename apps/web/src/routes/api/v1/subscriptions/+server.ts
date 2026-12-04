import { followFeed, listSubscriptions, runtime } from '@hotaru/core';
import { subscribeRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { refuseOverQuota } from '#lib/server/quota.ts';
import { explainSourceError } from '#lib/server/sources.ts';
import type { RequestHandler } from './$types';

/** The user's subscriptions, with each source's health and schedule. */
export const GET: RequestHandler = ({ locals }) =>
	json({ subscriptions: listSubscriptions(runtime().db, locals.user!.id) });

/**
 * Follows a feed by its address. A new source is fetched once first: 201 with the result, or
 * 422 when that fails (nothing is kept). 200 when the user already followed it. 403 when the
 * account follows as many sources as it may, or keeps as much text (SI-563).
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const input = await readBody(request, subscribeRequest);
	try {
		const result = await followFeed(runtime().db, locals.user!.id, input);
		return json(result, { status: result.created ? 201 : 200 });
	} catch (e) {
		refuseOverQuota(e);
		const message = explainSourceError(e);
		if (message) error(422, message);
		throw e;
	}
};
