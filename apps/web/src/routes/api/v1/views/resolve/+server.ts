import { parseViewSpec, resolveView, runtime } from '@hotaru/core';
import { viewResolveRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { viewCall } from '#lib/server/views.ts';
import type { RequestHandler } from './$types';

/**
 * A view's spec with your items, stories and keywords filled in (SI-548): what the page shows.
 * Changes nothing, so a read token may ask too. 422 with every problem for an invalid spec.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { spec } = await readBody(request, viewResolveRequest);
	return viewCall(() => ({
		view: resolveView(runtime().db, locals.user!.id, parseViewSpec(spec))
	}));
};
