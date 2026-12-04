import { authSettings, createInvite, emailInvite, RegistrationError, runtime } from '@hotaru/core';
import { createInviteRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { inviteJson, requireAdmin } from '#lib/server/accounts.ts';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/**
 * Makes a single-use invite (SI-564). Admins only. Its link is in the answer this once; only a
 * hash of the code is kept. An invite for an email is also emailed there when this instance sends
 * email (SI-575): the answer says whether it was. docs/accounts.md#invites
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	requireAdmin(locals);
	const input = await readBody(request, createInviteRequest);
	let created: ReturnType<typeof createInvite>;
	try {
		created = createInvite(runtime().db, locals.user!.id, input);
	} catch (e) {
		if (e instanceof RegistrationError) error(400, e.message);
		throw e;
	}
	const { code, invite } = created;
	const url = new URL('/register', authSettings().baseURL);
	url.searchParams.set('invite', code);
	// Sending never fails the request: the link is in the answer either way.
	const emailed = invite.email ? await emailInvite(invite.email, url.href) : false;
	return json({ invite: inviteJson(invite), url: url.href, emailed }, { status: 201 });
};
