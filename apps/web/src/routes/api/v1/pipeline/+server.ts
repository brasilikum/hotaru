import {
	decodeExecutionCursor,
	describeStages,
	encodeExecutionCursor,
	executionCounts,
	extractionFailures,
	listExecutions,
	runtime
} from '@hotaru/core';
import { pipelineQuery } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { currentStages } from '#lib/server/pipeline.ts';
import type { RequestHandler } from './$types';

/** Your items in the AI pipeline, most recently changed first, with the stages (SI-533). */
export const GET: RequestHandler = ({ url, locals }) => {
	const parsed = pipelineQuery.safeParse(Object.fromEntries(url.searchParams));
	if (!parsed.success) error(400, parsed.error.issues[0]?.message ?? 'Invalid query.');
	const { status, limit, before } = parsed.data;
	const { db } = runtime();
	const userId = locals.user!.id;
	const cursor = decodeExecutionCursor(before);
	if (before && !cursor) error(400, 'Invalid `before`: pass `nextBefore` of the previous page.');
	const executions = listExecutions(db, userId, { status, limit, before: cursor });
	const last = executions.at(-1);
	return json({
		stages: describeStages(db, userId, currentStages()),
		extractionFailures: extractionFailures(db, userId),
		counts: executionCounts(db, userId),
		executions,
		nextBefore: executions.length === limit && last ? encodeExecutionCursor(last) : null
	});
};
