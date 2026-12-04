import { rerunItem, runtime } from '@hotaru/core';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Runs the AI pipeline for the item again, from the first stage (SI-533). */
export const POST: RequestHandler = ({ params, locals }) => {
	const result = rerunItem(runtime().db, locals.user!.id, params.id);
	if (result === 'not_found') error(404, 'Item not found.');
	if (result === 'busy') error(409, 'The item is already queued or running.');
	// Picked up by the pipeline's next round, within seconds.
	void runtime().pipeline?.tick();
	return json({ status: 'queued' }, { status: 202 });
};
