import { discoverForUser, runtime } from '@hotaru/core';
import { discoverRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { explainSourceError } from '#lib/server/sources.ts';
import type { RequestHandler } from './$types';

/**
 * The feeds at the address of a site or feed, each marked when the user follows it already.
 * A POST because the server fetches the address. 422 when there is no feed there.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { url } = await readBody(request, discoverRequest);
	try {
		return json({ feeds: await discoverForUser(runtime().db, locals.user!.id, url) });
	} catch (e) {
		const message = explainSourceError(e);
		if (message) error(422, message);
		throw e;
	}
};
