import { rankingSettings, runtime, updateRankingSettings } from '@hotaru/core';
import { rankingSettingsRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** How much each part of the For you rank counts (SI-542). docs/ranking.md */
export const GET: RequestHandler = ({ locals }) =>
	json(rankingSettings(runtime().db, locals.user!.id));

/** Changes the ranking factors or the half-life. The stream ranks with them at once. */
export const PUT: RequestHandler = async ({ request, locals }) => {
	const patch = await readBody(request, rankingSettingsRequest);
	return json(updateRankingSettings(runtime().db, locals.user!.id, patch));
};
