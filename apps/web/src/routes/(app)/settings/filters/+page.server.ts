import { listFilterRules, listSubscriptions, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/**
 * Filters and mute words (SI-554): rules that mute items before the stream and the AI pipeline.
 * Changes go through /api/v1/filters, from the page. docs/filters.md
 */
export const load: PageServerLoad = ({ locals }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	return {
		rules: listFilterRules(db, userId).map((rule) => ({
			...rule,
			expiresAt: rule.expiresAt?.toISOString() ?? null,
			createdAt: rule.createdAt.toISOString(),
			updatedAt: rule.updatedAt.toISOString()
		})),
		sources: listSubscriptions(db, userId)
			.map(({ sourceId, title }) => ({ id: sourceId, title }))
			.sort((a, b) => a.title.localeCompare(b.title))
	};
};
