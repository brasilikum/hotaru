import {
	deleteModelKey,
	ModelKeyError,
	modelKeyStatus,
	runtime,
	setModelKey,
	type ModelKeyStatus
} from '@hotaru/core';
import { modelKeyRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

// Your own OpenRouter key (SI-564). Only a logged-in browser gets here (scope `session`), and the
// key never comes back: only whether one is set and its last four characters. docs/costs.md

const statusJson = (status: ModelKeyStatus) => ({
	...status,
	updatedAt: status.updatedAt?.toISOString() ?? null
});

export const GET: RequestHandler = ({ locals }) =>
	json(statusJson(modelKeyStatus(runtime().db, locals.user!.id)));

/** Checks the key with OpenRouter, then stores it encrypted. 400 when OpenRouter refuses it. */
export const PUT: RequestHandler = async ({ request, locals }) => {
	const { key } = await readBody(request, modelKeyRequest);
	try {
		return json(statusJson(await setModelKey(runtime().db, locals.user!.id, key)));
	} catch (e) {
		if (e instanceof ModelKeyError) error(e.kind === 'unavailable' ? 502 : 400, e.message);
		throw e;
	}
};

/** Removes the key: the instance's key and the account's budget limit apply again. */
export const DELETE: RequestHandler = ({ locals }) => {
	deleteModelKey(runtime().db, locals.user!.id);
	return new Response(null, { status: 204 });
};
