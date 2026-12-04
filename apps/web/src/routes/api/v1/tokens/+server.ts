import { createApiToken, listApiTokens, runtime } from '@hotaru/core';
import { createApiTokenRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

// Only a logged-in browser gets here: the capability list makes these `session`, so a token,
// even a leaked write token, can't make more tokens (hooks.server.ts). docs/auth.md

/** Your API tokens, newest first, without their secrets. */
export const GET: RequestHandler = ({ locals }) =>
	json({ tokens: listApiTokens(runtime().db, locals.user!.id) });

/** A new token. Its secret is in the answer this once; only its hash is kept. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const input = await readBody(request, createApiTokenRequest);
	const { token, record } = createApiToken(runtime().db, locals.user!.id, input);
	return json({ token: { ...record, lastUsedAt: null }, secret: token }, { status: 201 });
};
