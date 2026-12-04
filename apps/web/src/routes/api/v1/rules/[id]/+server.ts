import { deleteActionRule, getActionRule, runtime, updateActionRule } from '@hotaru/core';
import { actionRulePatchRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { filterChange } from '#lib/server/filters.ts';
import type { RequestHandler } from './$types';

/** One rule. */
export const GET: RequestHandler = ({ params, locals }) =>
	filterChange(() => ({ rule: getActionRule(runtime().db, locals.user!.id, params.id) }));

/** Renames, changes, pauses or resumes the rule. Items it ran on keep what it did. */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const patch = await readBody(request, actionRulePatchRequest);
	return filterChange(() => ({
		rule: updateActionRule(runtime().db, locals.user!.id, params.id, patch)
	}));
};

/** Deletes the rule. Items it ran on keep what it did. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	const answer = filterChange(() => deleteActionRule(runtime().db, locals.user!.id, params.id));
	return answer.ok ? new Response(null, { status: 204 }) : answer;
};
