import { costOverview, runtime, setAiBudget } from '@hotaru/core';
import { aiBudgetRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { refuseOverQuota } from '#lib/server/quota.ts';
import type { RequestHandler } from './$types';

/**
 * Sets your monthly AI budget in US dollars. 0 turns paid stages off. 403 above your account's
 * limit (SI-563).
 */
export const PUT: RequestHandler = async ({ request, locals }) => {
	const { budgetUsd } = await readBody(request, aiBudgetRequest);
	const { db } = runtime();
	try {
		setAiBudget(db, locals.user!.id, budgetUsd);
	} catch (e) {
		refuseOverQuota(e);
		throw e;
	}
	return json(costOverview(db, locals.user!.id, new Date()));
};
