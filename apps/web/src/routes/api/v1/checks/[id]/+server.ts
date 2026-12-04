import { deleteCheck, getCheck, runtime, updateCheck } from '@hotaru/core';
import { checkPatchRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { checkChange } from '#lib/server/checks.ts';
import type { RequestHandler } from './$types';

/** One of your checks (SI-567). */
export const GET: RequestHandler = ({ params, locals }) =>
	checkChange(() => ({ check: getCheck(runtime().db, locals.user!.id, params.id) }));

/**
 * Changes the check. A change to what it asks (type, question, ends, levels, options) drops its
 * answers; a new name, icon, colors, order or turning it on or off keeps them.
 */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const patch = await readBody(request, checkPatchRequest);
	return checkChange(() => ({
		check: updateCheck(runtime().db, locals.user!.id, params.id, patch)
	}));
};

/** Deletes the check with its answers. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	const answer = checkChange(() => deleteCheck(runtime().db, locals.user!.id, params.id));
	return answer.ok ? new Response(null, { status: 204 }) : answer;
};
