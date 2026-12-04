import { mymindSpaceChoices, runtime } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** The user's MyMind spaces, to send items into (SI-562). 409 when not connected. */
export const GET: RequestHandler = async ({ locals }) => {
	const result = await mymindSpaceChoices(runtime().db, locals.user!.id);
	if (!result.ok) error(result.reason === 'not_connected' ? 409 : 502, result.message);
	return json({ spaces: result.spaces });
};
