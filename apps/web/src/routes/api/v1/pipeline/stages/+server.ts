import { describeStages, runtime, setPipelineStages } from '@hotaru/core';
import { pipelineStagesRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { currentStages } from '#lib/server/pipeline.ts';
import type { RequestHandler } from './$types';

/** Turns pipeline stages on or off for the user's items. */
export const PATCH: RequestHandler = async ({ request, locals }) => {
	const { stages: patch } = await readBody(request, pipelineStagesRequest);
	const stages = currentStages();
	const unknown = Object.keys(patch).find((name) => !stages.some((stage) => stage.name === name));
	if (unknown) error(400, `There is no stage named “${unknown}”.`);
	const { db } = runtime();
	setPipelineStages(db, locals.user!.id, patch);
	return json({ stages: describeStages(db, locals.user!.id, stages) });
};
