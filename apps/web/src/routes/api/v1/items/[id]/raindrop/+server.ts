import { getItem, raindropSave, runtime, saveToRaindrop } from '@hotaru/core';
import { raindropSaveRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** Where the item was saved to Raindrop, and whether it got there (SI-531). */
export const GET: RequestHandler = ({ params, locals }) => {
	const { db } = runtime();
	if (!getItem(db, locals.user!.id, params.id)) error(404, 'That item isn’t in your stream.');
	return json({ save: raindropSave(db, locals.user!.id, params.id) });
};

/**
 * Saves the item to the user's Raindrop, or updates its bookmark. 502 with the reason when
 * Raindrop fails; the stored save says whether Hotaru tries again.
 */
export const POST: RequestHandler = async ({ params, request, locals }) => {
	const input = await readBody(request, raindropSaveRequest);
	const { db } = runtime();
	const userId = locals.user!.id;
	const result = await saveToRaindrop(db, userId, params.id, input);
	if (result.ok) return json({ save: result.save });
	if (result.reason === 'not_found') error(404, result.message);
	if (result.reason === 'not_connected') error(409, result.message);
	if (result.reason === 'no_link') error(422, result.message);
	return json(
		{ error: 'save_failed', message: result.message, save: raindropSave(db, userId, params.id) },
		{ status: 502 }
	);
};
