import { checkPassword, runtime } from '@hotaru/core';
import { changePasswordRequest } from '@hotaru/sdk';
import { error } from '@sveltejs/kit';
import { APIError } from 'better-auth/api';
import { getAuth } from '#lib/server/auth.ts';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/**
 * Changes your password (SI-579), once the current one checks out. Better Auth ends every other
 * session and gives this browser a new one, so it stays logged in. 403 for a wrong current
 * password, 400 for a new one that's too short or too long. docs/accounts.md
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { currentPassword, newPassword } = await readBody(request, changePasswordRequest);
	// Checked against the account the request belongs to, as deleting it is, before Better Auth
	// checks it again for the session in the cookie.
	if (!(await checkPassword(getAuth(), runtime().db, locals.user!.id, currentPassword))) {
		error(403, 'That password isn’t right.');
	}
	try {
		await getAuth().api.changePassword({
			body: { currentPassword, newPassword, revokeOtherSessions: true },
			headers: request.headers
		});
	} catch (e) {
		if (!(e instanceof APIError)) throw e;
		const code = (e.body as { code?: string } | undefined)?.code;
		if (code === 'INVALID_PASSWORD') error(403, 'That password isn’t right.');
		if (code === 'PASSWORD_TOO_SHORT') error(400, 'The new password needs at least 12 characters.');
		if (code === 'PASSWORD_TOO_LONG') error(400, 'The new password is too long.');
		error(e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500, e.message);
	}
	return new Response(null, { status: 204 });
};
