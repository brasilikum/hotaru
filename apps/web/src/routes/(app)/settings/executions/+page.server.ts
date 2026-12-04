import {
	budgetStatus,
	decodeExecutionCursor,
	describeStages,
	encodeExecutionCursor,
	executionCounts,
	extractionFailures,
	listExecutions,
	PIPELINE_STATUSES,
	runtime,
	type PipelineStatus
} from '@hotaru/core';
import { budgetDates, costEstimate } from '#lib/server/costs.ts';
import { currentStages } from '#lib/server/pipeline.ts';
import type { PageServerLoad } from './$types';

const PAGE_SIZE = 50;

/** Whether the user's budget is reached, and when it starts again. */
function budgetReached(db: ReturnType<typeof runtime>['db'], userId: string) {
	const status = budgetStatus(db, userId, new Date());
	return { reached: status.reached, resetDay: budgetDates(status).resetDay };
}

/**
 * The AI pipeline's work on each of the user's items (SI-533). Stage switches and "Run again"
 * go through /api/v1, from the page.
 */
export const load: PageServerLoad = ({ locals, url }) => {
	const { db } = runtime();
	const userId = locals.user!.id;
	const param = url.searchParams.get('status');
	const status = PIPELINE_STATUSES.includes(param as PipelineStatus)
		? (param as PipelineStatus)
		: undefined;
	const before = decodeExecutionCursor(url.searchParams.get('before'));
	const executions = listExecutions(db, userId, { status, before, limit: PAGE_SIZE });
	const last = executions.at(-1);
	return {
		status,
		stages: describeStages(db, userId, currentStages()),
		extractionFailures: extractionFailures(db, userId),
		counts: executionCounts(db, userId),
		executions,
		nextBefore: executions.length === PAGE_SIZE && last ? encodeExecutionCursor(last) : null,
		running: Boolean(runtime().pipeline),
		/** What one run of an item costs with the paid stages that are on (SI-534). */
		estimate: costEstimate(userId, 1),
		budget: budgetReached(db, userId)
	};
};
