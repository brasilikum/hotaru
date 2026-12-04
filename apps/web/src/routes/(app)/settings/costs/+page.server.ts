import {
	CHECK_PREVIEW_STAGE,
	TOPICS_STAGE,
	RECIPE_STAGE,
	checkCosts,
	costOverview,
	listChecks,
	MAX_MONTHLY_BUDGET_USD,
	modelKeyStatus,
	runtime
} from '@hotaru/core';
import { budgetDates } from '#lib/server/costs.ts';
import { currentStages } from '#lib/server/pipeline.ts';
import type { PageServerLoad } from './$types';

/** What the AI pipeline costs you, and your monthly budget (SI-534). Saved through /api/v1/costs/budget. */
export const load: PageServerLoad = ({ locals }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	const now = new Date();
	const costs = costOverview(db, userId, now);
	// Your own checks (SI-567) ride in the gate's call: an estimate per check, not ledger rows.
	const names = new Map(listChecks(db, userId).map((check) => [check.id, check.name]));
	const checkCostRows = checkCosts(db, userId, now).checks.flatMap((cost) =>
		cost.usdPerMonth > 0 ? [{ ...cost, name: names.get(cost.checkId) ?? '' }] : []
	);
	return {
		costs,
		checkCosts: checkCostRows,
		dates: budgetDates(costs),
		stageLabels: {
			...Object.fromEntries(currentStages().map((stage) => [stage.name, stage.label])),
			[CHECK_PREVIEW_STAGE]: 'Check previews',
			[TOPICS_STAGE]: 'Topics',
			[RECIPE_STAGE]: 'Web page recipes'
		} as Record<string, string>,
		// The account's limit, when an admin set one (SI-563).
		maxBudget: costs.budgetLimitUsd ?? MAX_MONTHLY_BUDGET_USD,
		// Your own OpenRouter key (SI-564): whether one is set and its end, never the key.
		modelKey: modelKeyStatus(db, userId)
	};
};
