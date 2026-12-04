import { createActionRule, listActionRules, runtime } from '@hotaru/core';
import { createActionRuleRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { filterChange } from '#lib/server/filters.ts';
import type { RequestHandler } from './$types';

/** Your rules, newest first: actions on new items that meet their conditions. docs/rules.md */
export const GET: RequestHandler = ({ locals }) =>
	json({ rules: listActionRules(runtime().db, locals.user!.id) });

/** Adds a rule. It runs on items that arrive from now on. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const input = await readBody(request, createActionRuleRequest);
	return filterChange(
		() => ({ rule: createActionRule(runtime().db, locals.user!.id, input) }),
		201
	);
};
