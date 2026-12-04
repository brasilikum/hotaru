import {
	connectRaindrop,
	disconnectRaindrop,
	RaindropError,
	raindropConnection,
	runtime,
	updateRaindropSettings,
	type RaindropConnection
} from '@hotaru/core';
import { raindropConnectRequest, raindropSettingsRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

const body = (connection: RaindropConnection | null) =>
	connection ? { connected: true, ...connection } : { connected: false };

/** The user's Raindrop connection (SI-531). The token is never sent back. */
export const GET: RequestHandler = ({ locals }) =>
	json(body(raindropConnection(runtime().db, locals.user!.id)));

/** Connects with a token from Raindrop's app settings. 422 when Raindrop rejects it. */
export const PUT: RequestHandler = async ({ request, locals }) => {
	const { token } = await readBody(request, raindropConnectRequest);
	try {
		return json(body(await connectRaindrop(runtime().db, locals.user!.id, token)));
	} catch (caught) {
		if (!(caught instanceof RaindropError)) throw caught;
		const status = caught.kind === 'unauthorized' ? 422 : 502;
		return json({ error: 'raindrop', message: caught.message }, { status });
	}
};

/** Changes the default collection and whether the save button asks first. */
export const PATCH: RequestHandler = async ({ request, locals }) => {
	const settings = await readBody(request, raindropSettingsRequest);
	const connection = updateRaindropSettings(runtime().db, locals.user!.id, settings);
	if (!connection) error(409, 'Connect Raindrop first.');
	return json(body(connection));
};

/** Forgets the token. Items already saved stay saved. */
export const DELETE: RequestHandler = ({ locals }) => {
	disconnectRaindrop(runtime().db, locals.user!.id);
	return new Response(null, { status: 204 });
};
