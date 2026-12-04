import { editSubscription, getSubscription, runtime, unsubscribe } from '@hotaru/core';
import { subscriptionPatchRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

const notFound = () => error(404, 'You don’t follow that source.');

/** One subscription with its source's health and schedule. */
export const GET: RequestHandler = ({ params, locals }) => {
	const subscription = getSubscription(runtime().db, locals.user!.id, params.id);
	return subscription ? json({ subscription }) : notFound();
};

/** Renames, pauses, retags, or sets full-article loading or "always show" for the subscription. Fields that aren't sent stay as they are. */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const patch = await readBody(request, subscriptionPatchRequest);
	const subscription = editSubscription(runtime().db, locals.user!.id, params.id, patch);
	return subscription ? json({ subscription }) : notFound();
};

/** Stops following the source. The user's items from it go too, except starred ones. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	if (!unsubscribe(runtime().db, locals.user!.id, params.id)) notFound();
	return new Response(null, { status: 204 });
};
