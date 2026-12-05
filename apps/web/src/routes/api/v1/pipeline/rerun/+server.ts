import { rerunFinishedItems, runtime } from '@hotaru/core';
import { pipelineRerunAllRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/**
 * Runs the AI pipeline again for every one of the user's skipped or failed items, like "Run
 * again" for each of them (docs/pipeline.md#re-runs). With `statuses`, only those.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { statuses } = await readBody(request, pipelineRerunAllRequest);
	const queued = rerunFinishedItems(runtime().db, locals.user!.id, statuses);
	// Picked up by the pipeline's next round, within seconds.
	void runtime().pipeline?.tick();
	return json({ queued }, { status: 202 });
};
