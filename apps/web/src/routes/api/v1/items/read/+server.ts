import { markItemsRead, runtime } from '@hotaru/core';
import { markItemsReadRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** Marks a batch of items read (or unread), e.g. the ones the reader scrolled past. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { itemIds, read } = await readBody(request, markItemsReadRequest);
	return json({ updated: markItemsRead(runtime().db, locals.user!.id, itemIds, read) });
};
