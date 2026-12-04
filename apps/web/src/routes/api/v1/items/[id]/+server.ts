import { getItem, runtime, updateItemState } from '@hotaru/core';
import { itemPatchRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** One item of the user's stream with its full content. */
export const GET: RequestHandler = ({ params, locals }) => {
	const item = getItem(runtime().db, locals.user!.id, params.id);
	if (!item) error(404, 'That item isn’t in your stream.');
	return json(item);
};

/** Marks the item read or unread, starred or not, or records a vote (SI-544). */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const patch = await readBody(request, itemPatchRequest);
	const changed = updateItemState(runtime().db, locals.user!.id, params.id, patch);
	if (!changed) error(404, 'That item isn’t in your stream.');
	return json({ updated: 1 });
};
