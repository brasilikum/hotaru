import { connectMymind, disconnectForward, runtime, updateForwardSettings } from '@hotaru/core';
import { mymindConnectRequest, mymindSettingsRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { connectionBody, connectionResponse, connectResponse } from '#lib/server/forwarding.ts';
import type { RequestHandler } from './$types';

/** The user's MyMind connection and routing (SI-562). The key's secret is never sent back. */
export const GET: RequestHandler = ({ locals }) => connectionResponse(locals.user!.id, 'mymind');

/** Connects with an access key from MyMind's extensions page. 422 when MyMind rejects it. */
export const PUT: RequestHandler = async ({ request, locals }) => {
	const key = await readBody(request, mymindConnectRequest);
	return connectResponse(() => connectMymind(runtime().db, locals.user!.id, key));
};

/** Changes the routing, the space and the tags. */
export const PATCH: RequestHandler = async ({ request, locals }) => {
	const settings = await readBody(request, mymindSettingsRequest);
	const connection = updateForwardSettings(runtime().db, locals.user!.id, 'mymind', settings);
	if (!connection) error(409, 'Connect MyMind first.');
	return json(connectionBody(connection));
};

/** Forgets the access key. Items already sent stay sent. */
export const DELETE: RequestHandler = ({ locals }) => {
	disconnectForward(runtime().db, locals.user!.id, 'mymind');
	return new Response(null, { status: 204 });
};
