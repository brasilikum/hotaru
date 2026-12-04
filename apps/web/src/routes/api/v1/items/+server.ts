import { addLink, runtime } from '@hotaru/core';
import { addLinkRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { refuseOverQuota } from '#lib/server/quota.ts';
import { explainSourceError } from '#lib/server/sources.ts';
import type { RequestHandler } from './$types';

/**
 * Adds a link to the user's stream by hand (SI-557): 201 with the new item, 200 when it was
 * added before, 422 when the page can't be fetched (nothing is kept), 403 when the account
 * keeps as much text as it may (SI-563).
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { url } = await readBody(request, addLinkRequest);
	try {
		const result = await addLink(runtime().db, locals.user!.id, url);
		return json(result, { status: result.created ? 201 : 200 });
	} catch (e) {
		refuseOverQuota(e);
		const message = explainSourceError(e);
		if (message) error(422, message);
		throw e;
	}
};
