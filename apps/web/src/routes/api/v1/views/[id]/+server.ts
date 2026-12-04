import {
	deleteSavedView,
	getSavedView,
	resolveView,
	runtime,
	SavedViewError,
	updateSavedView
} from '@hotaru/core';
import { updateViewRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { viewCall } from '#lib/server/views.ts';
import type { RequestHandler } from './$types';

/**
 * A pinned view (SI-548) with today's items filled in. `resolved` is null when its spec no
 * longer passes the check; `problems` says why.
 */
export const GET: RequestHandler = ({ params, locals }) =>
	viewCall(() => {
		const { db } = runtime();
		const view = getSavedView(db, locals.user!.id, params.id);
		if (!view) throw new SavedViewError('not_found', 'No such view.');
		return { view, resolved: view.spec ? resolveView(db, locals.user!.id, view.spec) : null };
	});

/** Renames the view, changes its spec (edited by hand), or both. 422 for an invalid spec. */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const patch = await readBody(request, updateViewRequest);
	return viewCall(() => ({
		view: updateSavedView(runtime().db, locals.user!.id, params.id, patch)
	}));
};

/** Unpins the view. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	const answer = viewCall(() => {
		deleteSavedView(runtime().db, locals.user!.id, params.id);
		return {};
	});
	return answer.ok ? new Response(null, { status: 204 }) : answer;
};
