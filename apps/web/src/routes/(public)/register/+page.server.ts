import {
	inviteForCode,
	registerAccount,
	RegistrationError,
	registrationMode,
	runtime
} from '@hotaru/core';
import { error, fail, redirect } from '@sveltejs/kit';
import { APIError } from 'better-auth/api';
import { clientAddress, getAuth, limits, tooManyAttempts } from '#lib/server/auth.ts';
import type { Actions, PageServerLoad } from './$types';

// Who may register is the admin's choice (SI-564, docs/accounts.md#registration): off, the page
// doesn't exist; `invite`, it needs a working invite link; `open`, anyone, who then confirms
// their email.

export const load: PageServerLoad = ({ locals, url }) => {
	if (locals.user) redirect(303, '/');
	const { db } = runtime();
	const mode = registrationMode(db);
	if (mode === 'off') error(404, 'Not Found');
	const code = url.searchParams.get('invite') ?? '';
	const invite = code ? inviteForCode(db, code) : null;
	if (mode === 'invite' && !invite) error(404, 'Not Found');
	return {
		invite: code && invite ? { code, email: invite.email } : null,
		// A link that doesn't work (any more), where registration is open anyway.
		inviteGone: !!code && !invite
	};
};

export const actions: Actions = {
	default: async (event) => {
		const { db } = runtime();
		if (registrationMode(db) === 'off') error(404, 'Not Found');
		const data = await event.request.formData();
		const values = {
			name: String(data.get('name') ?? '').trim(),
			username: String(data.get('username') ?? '').trim(),
			email: String(data.get('email') ?? '').trim()
		};
		const password = String(data.get('password') ?? '');
		const invite = String(data.get('invite') ?? '').trim();

		const check = limits.emailByAddress.hit(clientAddress(event));
		if (!check.ok) return fail(429, { ...values, message: tooManyAttempts(check.retryAfterMs) });

		const auth = getAuth();
		let account;
		try {
			account = await registerAccount(auth, db, {
				...values,
				username: values.username || undefined,
				password,
				invite: invite || undefined
			});
		} catch (e) {
			if (!(e instanceof RegistrationError)) throw e;
			return fail(400, { ...values, message: e.message });
		}

		if (!account.verified) {
			await auth.api.sendVerificationEmail({
				body: { email: account.email, callbackURL: '/login?verified=1' }
			});
			return { ...values, confirm: account.email };
		}
		try {
			await auth.api.signInEmail({
				body: { email: account.email, password },
				headers: event.request.headers
			});
		} catch (e) {
			if (!(e instanceof APIError)) throw e;
			redirect(303, '/login');
		}
		redirect(303, '/');
	}
};
