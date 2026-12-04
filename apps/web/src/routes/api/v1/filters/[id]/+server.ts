import { deleteFilterRule, getFilterRule, runtime, updateFilterRule } from '@hotaru/core';
import { filterPatchRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { filterChange, ruleInput } from '#lib/server/filters.ts';
import type { RequestHandler } from './$types';

/** One filter rule (SI-554). */
export const GET: RequestHandler = ({ params, locals }) =>
	filterChange(() => ({ rule: getFilterRule(runtime().db, locals.user!.id, params.id) }));

/** Renames, changes, pauses or resumes the rule, or sets its expiry. Its items are matched again. */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const patch = await readBody(request, filterPatchRequest);
	return filterChange(() => ({
		rule: updateFilterRule(runtime().db, locals.user!.id, params.id, ruleInput(patch))
	}));
};

/** Deletes the rule. Its items come back, unless another rule mutes them. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	const answer = filterChange(() => deleteFilterRule(runtime().db, locals.user!.id, params.id));
	return answer.ok ? new Response(null, { status: 204 }) : answer;
};
