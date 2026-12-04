import { createCheck, listChecks, runtime } from '@hotaru/core';
import { createCheckRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/body.ts';
import { checkChange } from '#lib/server/checks.ts';
import type { RequestHandler } from './$types';

/** Your own checks (SI-567), in their order. docs/checks.md */
export const GET: RequestHandler = ({ locals }) =>
	json({ checks: listChecks(runtime().db, locals.user!.id) });

/** Adds a check. The gate asks it for new items from now on. 422 when invalid or one too many. */
export const POST: RequestHandler = async ({ request, locals }) => {
	const input = await readBody(request, createCheckRequest);
	return checkChange(() => ({ check: createCheck(runtime().db, locals.user!.id, input) }), 201);
};
