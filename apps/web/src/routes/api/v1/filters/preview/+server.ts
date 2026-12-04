import { previewFilterRule, runtime } from '@hotaru/core';
import { filterPreviewRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { filterChange } from '#lib/server/filters.ts';
import type { RequestHandler } from './$types';

/**
 * What a rule would do, without saving it: "this rule would hide 23 items", and the newest of
 * them. With `ruleId`, the items that rule mutes now count too.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { conditions, ruleId } = await readBody(request, filterPreviewRequest);
	return filterChange(() =>
		previewFilterRule(runtime().db, locals.user!.id, conditions, { ruleId })
	);
};
