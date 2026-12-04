import { runtime, setRegistrationMode } from '@hotaru/core';
import { registrationRequest } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import { registrationJson, requireAdmin } from '#lib/server/accounts.ts';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** Who may register, and the invites (SI-564). Admins only. docs/accounts.md#registration */
export const GET: RequestHandler = ({ locals }) => {
	requireAdmin(locals);
	return json(registrationJson(runtime().db));
};

/** Closes registration, or opens it to people with an invite or to anyone. Admins only. */
export const PUT: RequestHandler = async ({ request, locals }) => {
	requireAdmin(locals);
	const { mode } = await readBody(request, registrationRequest);
	const { db } = runtime();
	setRegistrationMode(db, mode);
	return json(registrationJson(db));
};
