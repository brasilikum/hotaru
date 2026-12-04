import { deleteKeyword, getKeyword, runtime, updateKeyword } from '@hotaru/core';
import { keywordPatchRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { keywordChange } from '#lib/server/keywords.ts';
import type { RequestHandler } from './$types';

const notFound = () => error(404, 'No such keyword.');

/** One keyword with its weight and item count. */
export const GET: RequestHandler = ({ params, locals }) => {
	const keyword = getKeyword(runtime().db, locals.user!.id, params.id);
	return keyword ? json({ keyword }) : notFound();
};

/**
 * Renames, weighs or pauses the keyword. A name another keyword has answers 409 with `conflict`,
 * unless `merge` is true.
 */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const patch = await readBody(request, keywordPatchRequest);
	return keywordChange(() => updateKeyword(runtime().db, locals.user!.id, params.id, patch));
};

/** Deletes the keyword from every item. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	if (!deleteKeyword(runtime().db, locals.user!.id, params.id)) notFound();
	return new Response(null, { status: 204 });
};
