import { AccountError, checkPassword, deleteAccount, runtime } from '@hotaru/core';
import { deleteAccountRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { getAuth } from '#lib/server/auth.ts';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/** The user behind the session or API token. Lets clients check their token. */
export const GET: RequestHandler = ({ locals }) =>
	json({ user: locals.user, auth: { method: locals.authMethod, scope: locals.tokenScope } });

/**
 * Deletes your account and everything it owns (SI-563), once your password checks out. 403 for a
 * wrong password, or when you're the last admin. The session ends with it. docs/accounts.md
 */
export const DELETE: RequestHandler = async ({ request, locals, cookies }) => {
	const { password } = await readBody(request, deleteAccountRequest);
	const { db } = runtime();
	const userId = locals.user!.id;
	if (!(await checkPassword(getAuth(), db, userId, password))) {
		error(403, 'That password isn’t right.');
	}
	try {
		deleteAccount(db, userId);
	} catch (e) {
		if (e instanceof AccountError) error(e.kind === 'not_found' ? 404 : 403, e.message);
		throw e;
	}
	// The session row went with the account; the cookie goes too.
	for (const { name } of cookies.getAll()) {
		if (name.includes('better-auth')) cookies.delete(name, { path: '/' });
	}
	return new Response(null, { status: 204 });
};
