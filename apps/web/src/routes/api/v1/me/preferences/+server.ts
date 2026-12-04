import { readingPreferences, runtime, updateReadingPreferences } from '@hotaru/core';
import { readingPreferencesRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** How the app reads and writes for you: when items count as read, YouTube, the date format. */
export const GET: RequestHandler = ({ locals }) =>
	json(readingPreferences(runtime().db, locals.user!.id));

/** Changes some of them; unsent ones stay. docs/stream.md */
export const PATCH: RequestHandler = async ({ request, locals }) => {
	const patch = await readBody(request, readingPreferencesRequest);
	return json(updateReadingPreferences(runtime().db, locals.user!.id, patch));
};
