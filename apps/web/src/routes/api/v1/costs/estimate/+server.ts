import { costEstimateQuery } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { costEstimate } from '#lib/server/costs.ts';
import type { RequestHandler } from './$types';

/** What running your paid stages over `items` items would cost, from the last 30 days. */
export const GET: RequestHandler = ({ url, locals }) => {
	const parsed = costEstimateQuery.safeParse(Object.fromEntries(url.searchParams));
	if (!parsed.success) error(400, parsed.error.issues[0]?.message ?? 'Invalid query.');
	return json(costEstimate(locals.user!.id, parsed.data.items));
};
