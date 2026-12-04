import { itemTranscript, runtime } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * A video's transcript (SI-535), for reading it in the reader. 404 when the item isn't the
 * user's, has no transcript, or its text was pruned after 90 days.
 */
export const GET: RequestHandler = ({ params, locals }) => {
	const transcript = itemTranscript(runtime().db, locals.user!.id, params.id);
	if (!transcript) error(404, 'This item has no transcript.');
	return json({ transcript: transcript.text, wordCount: transcript.wordCount });
};
