import { checkPassword, registrationMode, runtime, unconfirmedAccount } from '@hotaru/core';
import { fail, redirect } from '@sveltejs/kit';
import { APIError } from 'better-auth/api';
import { clientAddress, getAuth, limits, safeRedirect, tooManyAttempts } from '#lib/server/auth.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, url }) => {
	if (locals.user) redirect(303, safeRedirect(url.searchParams.get('redirectTo')));
	return {
		// With invites, the link comes with the invite: only open registration is linked here.
		registrationOpen: registrationMode(runtime().db) === 'open',
		passwordReset: url.searchParams.has('reset'),
		emailVerified: url.searchParams.has('verified')
	};
};

export const actions: Actions = {
	default: async (event) => {
		const data = await event.request.formData();
		const identifier = String(data.get('identifier') ?? '').trim();
		const password = String(data.get('password') ?? '');
		if (!identifier || !password) {
			return fail(400, { identifier, message: 'Enter your email or username and password.' });
		}

		const accountKey = identifier.toLowerCase();
		const address = clientAddress(event);
		const byAddress = limits.loginByAddress.hit(address);
		for (const check of [byAddress, limits.loginByAccount.hit(accountKey)]) {
			if (!check.ok) return fail(429, { identifier, message: tooManyAttempts(check.retryAfterMs) });
		}

		const auth = getAuth();
		const headers = event.request.headers;
		try {
			if (identifier.includes('@')) {
				await auth.api.signInEmail({ body: { email: identifier, password }, headers });
			} else {
				await auth.api.signInUsername({ body: { username: identifier, password }, headers });
			}
		} catch (error) {
			if (!(error instanceof APIError)) throw error;
			if (await waitsForEmail(identifier, password))
				return fail(403, {
					identifier,
					message: 'Confirm your email first. We sent you a new link; it works for 24 hours.'
				});
			return fail(400, { identifier, message: 'Wrong email, username or password.' });
		}

		// Only failed attempts count: a household or office behind one address can log in often.
		limits.loginByAddress.refund(address, byAddress);
		limits.loginByAccount.reset(accountKey);
		redirect(303, safeRedirect(event.url.searchParams.get('redirectTo')));
	}
};

/**
 * Whether the login failed only because the account waits for its email to be confirmed (open
 * registration, SI-564). Then a new link goes out. Only with the right password, so the answer
 * tells a stranger nothing about the account.
 */
async function waitsForEmail(identifier: string, password: string): Promise<boolean> {
	const { db } = runtime();
	const user = unconfirmedAccount(db, identifier);
	if (!user) return false;
	const auth = getAuth();
	if (!(await checkPassword(auth, db, user.id, password))) return false;
	await auth.api.sendVerificationEmail({
		body: { email: user.email, callbackURL: '/login?verified=1' }
	});
	return true;
}
