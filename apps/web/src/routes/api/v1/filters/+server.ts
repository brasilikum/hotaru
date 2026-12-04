import { createFilterRule, listFilterRules, runtime } from '@hotaru/core';
import { createFilterRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { filterChange, ruleInput } from '#lib/server/filters.ts';
import type { RequestHandler } from './$types';

/** Your filter rules (SI-554), newest first, with how many items each mutes. docs/filters.md */
export const GET: RequestHandler = ({ locals }) =>
	json({ rules: listFilterRules(runtime().db, locals.user!.id) });

/** Adds a rule. It mutes what it matches at once, existing items included. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const input = await readBody(request, createFilterRequest);
	return filterChange(
		() => ({ rule: createFilterRule(runtime().db, locals.user!.id, ruleInput(input)) }),
		201
	);
};
