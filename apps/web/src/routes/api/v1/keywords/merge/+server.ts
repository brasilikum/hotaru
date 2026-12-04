import { mergeKeywords, runtime } from '@hotaru/core';
import { mergeKeywordsRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { keywordChange } from '#lib/server/keywords.ts';
import type { RequestHandler } from './$types';

/** Merges keywords into one. A keyword that already has the name is merged in too. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { keywordIds, name } = await readBody(request, mergeKeywordsRequest);
	return keywordChange(() => mergeKeywords(runtime().db, locals.user!.id, keywordIds, name));
};
