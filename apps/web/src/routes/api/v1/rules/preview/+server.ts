import { previewActionRule, runtime } from '@hotaru/core';
import { actionRulePreviewRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { filterChange } from '#lib/server/filters.ts';
import type { RequestHandler } from './$types';

/**
 * Which of your items a rule's conditions match now, without saving it, and the newest of them.
 * A rule runs on new items only: this shows what it would have caught.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { conditions } = await readBody(request, actionRulePreviewRequest);
	return filterChange(() => previewActionRule(runtime().db, locals.user!.id, conditions));
};
