import { mergeTags, runtime } from '@hotaru/core';
import { mergeTagsRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { tagChange } from '#lib/server/tags.ts';
import type { RequestHandler } from './$types';

/** Merges tags into one. A tag that already has the name is merged in too. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { tagIds, name } = await readBody(request, mergeTagsRequest);
	return tagChange(() => mergeTags(runtime().db, locals.user!.id, tagIds, name));
};
