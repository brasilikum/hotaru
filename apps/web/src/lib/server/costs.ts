import { budgetStatus, estimateCost, pipelineStageSettings, runtime } from '@hotaru/core';
import { currentStages } from './pipeline.ts';

/**
 * What running the user's paid stages that are on over `items` items would cost, and whether
 * it fits in what is left of this month's budget (SI-534).
 */
export function costEstimate(userId: string, items: number, now = new Date()) {
	const { db } = runtime();
	const stages = currentStages();
	const enabled = pipelineStageSettings(db, userId, stages);
	const paid = stages.filter((stage) => stage.paid && enabled[stage.name]).map((s) => s.name);
	const estimate = estimateCost(db, userId, { items, stages: paid, now });
	return {
		...estimate,
		fitsBudget: estimate.costUsd <= budgetStatus(db, userId, now).remainingUsd
	};
}

/**
 * The month and the day the budget starts again, written in the user's time zone, which may
 * differ from the browser's: "November" and "December 1".
 */
export function budgetDates(status: { monthStart: Date; resetsAt: Date; timeZone: string }) {
	const format = (options: Intl.DateTimeFormatOptions, date: Date) =>
		new Intl.DateTimeFormat('en-US', { ...options, timeZone: status.timeZone }).format(date);
	return {
		month: format({ month: 'long' }, status.monthStart),
		resetDay: format({ month: 'long', day: 'numeric' }, status.resetsAt)
	};
}
