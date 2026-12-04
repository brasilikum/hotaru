import { revokeApiToken, runtime } from '@hotaru/core';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Revokes the token: it stops working at once. Browser session only (see ../+server.ts). */
export const DELETE: RequestHandler = ({ params, locals }) => {
	if (!revokeApiToken(runtime().db, locals.user!.id, params.id)) error(404, 'No such token.');
	return new Response(null, { status: 204 });
};
