import { createKeyword, listKeywords, runtime } from '@hotaru/core';
import { createKeywordRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { keywordChange } from '#lib/server/keywords.ts';
import type { RequestHandler } from './$types';

/**
 * Your keywords by name (SI-537), each with its weight and how many items have it. `q` keeps
 * those whose name contains it.
 */
export const GET: RequestHandler = ({ url, locals }) =>
	json({
		keywords: listKeywords(runtime().db, locals.user!.id, {
			query: url.searchParams.get('q')?.slice(0, 200) || undefined
		})
	});

/** Adds a keyword, with a weight, before any item has it. 409 when the name is taken. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const input = await readBody(request, createKeywordRequest);
	return keywordChange(() => createKeyword(runtime().db, locals.user!.id, input), 201);
};
