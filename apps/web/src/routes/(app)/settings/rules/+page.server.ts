import {
	forwardConnected,
	listActionRules,
	listSubscriptions,
	raindropConnection,
	runtime
} from '@hotaru/core';
import type { PageServerLoad } from './$types';

/**
 * Rules: actions on new items that meet their conditions, such as "mark as read" or "save to
 * Raindrop". Changes go through /api/v1/rules, from the page. docs/rules.md
 */
export const load: PageServerLoad = ({ locals }) => {
	const db = runtime().db;
	const userId = locals.user!.id;
	const raindrop = raindropConnection(db, userId);
	return {
		rules: listActionRules(db, userId).map((rule) => ({
			...rule,
			lastAppliedAt: rule.lastAppliedAt?.toISOString() ?? null,
			createdAt: rule.createdAt.toISOString(),
			updatedAt: rule.updatedAt.toISOString()
		})),
		sources: listSubscriptions(db, userId)
			.map(({ sourceId, title }) => ({ id: sourceId, title }))
			.sort((a, b) => a.title.localeCompare(b.title)),
		raindrop: raindrop ? { defaultCollectionId: raindrop.defaultCollectionId } : null,
		/** Readwise Reader and MyMind (SI-562): which are connected. */
		forwardTo: forwardConnected(db, userId)
	};
};
