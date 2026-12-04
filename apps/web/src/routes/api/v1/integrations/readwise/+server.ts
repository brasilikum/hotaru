import { connectReadwise, disconnectForward, runtime, updateForwardSettings } from '@hotaru/core';
import { readwiseConnectRequest, readwiseSettingsRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { connectionBody, connectionResponse, connectResponse } from '#lib/server/forwarding.ts';
import type { RequestHandler } from './$types';

/** The user's Readwise Reader connection and routing (SI-562). The token is never sent back. */
export const GET: RequestHandler = ({ locals }) => connectionResponse(locals.user!.id, 'readwise');

/** Connects with an access token from readwise.io/access_token. 422 when Readwise rejects it. */
export const PUT: RequestHandler = async ({ request, locals }) => {
	const { token } = await readBody(request, readwiseConnectRequest);
	return connectResponse(() => connectReadwise(runtime().db, locals.user!.id, token));
};

/** Changes the routing, the location and the tags. */
export const PATCH: RequestHandler = async ({ request, locals }) => {
	const settings = await readBody(request, readwiseSettingsRequest);
	const connection = updateForwardSettings(runtime().db, locals.user!.id, 'readwise', settings);
	if (!connection) error(409, 'Connect Readwise Reader first.');
	return json(connectionBody(connection));
};

/** Forgets the token. Items already sent stay sent. */
export const DELETE: RequestHandler = ({ locals }) => {
	disconnectForward(runtime().db, locals.user!.id, 'readwise');
	return new Response(null, { status: 204 });
};
