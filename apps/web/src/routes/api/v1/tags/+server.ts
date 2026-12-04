import { createTag, listTagCounts, runtime } from '@hotaru/core';
import { createTagRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { tagChange } from '#lib/server/tags.ts';
import type { RequestHandler } from './$types';

/** The user's tags by name, each with how many sources carry it. */
export const GET: RequestHandler = ({ locals }) =>
	json({ tags: listTagCounts(runtime().db, locals.user!.id) });

/** Creates a tag on some of the user's sources. 409 when the name is taken. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const input = await readBody(request, createTagRequest);
	return tagChange(() => createTag(runtime().db, locals.user!.id, input), 201);
};
