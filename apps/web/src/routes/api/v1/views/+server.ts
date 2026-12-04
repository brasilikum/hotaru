import { listSavedViews, runtime, saveView } from '@hotaru/core';
import { saveViewRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { viewCall } from '#lib/server/views.ts';
import type { RequestHandler } from './$types';

/** Your pinned views (SI-548), newest first. docs/views.md */
export const GET: RequestHandler = ({ locals }) =>
	json({ views: listSavedViews(runtime().db, locals.user!.id) });

/** Pins a view. The same spec again returns the view already pinned. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { spec, title } = await readBody(request, saveViewRequest);
	return viewCall(() => ({ view: saveView(runtime().db, locals.user!.id, { spec, title }) }), 201);
};
