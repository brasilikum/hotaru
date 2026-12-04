import { runtime, updateGateSettings } from '@hotaru/core';
import { gateSettingsRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { gateOverview } from '#lib/server/gate.ts';
import type { RequestHandler } from './$types';

/** Your gate settings (SI-539): interests and threshold. */
export const GET: RequestHandler = ({ locals }) =>
	json(gateOverview(runtime().db, locals.user!.id));

/** Changes your gate settings. A new threshold applies to the items already judged at once. */
export const PUT: RequestHandler = async ({ request, locals }) => {
	const patch = await readBody(request, gateSettingsRequest);
	const { db } = runtime();
	updateGateSettings(db, locals.user!.id, patch);
	return json(gateOverview(db, locals.user!.id));
};
