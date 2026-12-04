import { RegistrationError, revokeInvite, runtime } from '@hotaru/core';
import { error } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/accounts.ts';
import type { RequestHandler } from './$types';

/** Revokes an invite that wasn't used yet (SI-564). Admins only. */
export const DELETE: RequestHandler = ({ params, locals }) => {
	requireAdmin(locals);
	try {
		revokeInvite(runtime().db, params.id);
	} catch (e) {
		if (e instanceof RegistrationError) error(404, e.message);
		throw e;
	}
	return new Response(null, { status: 204 });
};
