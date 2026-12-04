import { mailDelivers } from '@hotaru/core';
import { fail } from '@sveltejs/kit';
import { APIError } from 'better-auth/api';
import { clientAddress, getAuth, limits, tooManyAttempts } from '#lib/server/auth.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = () => ({ emailDelivers: mailDelivers() });

export const actions: Actions = {
	default: async (event) => {
		const email = String((await event.request.formData()).get('email') ?? '').trim();
		if (!email) return fail(400, { email, message: 'Enter your email.' });

		const check = limits.emailByAddress.hit(clientAddress(event));
		if (!check.ok) return fail(429, { email, message: tooManyAttempts(check.retryAfterMs) });

		try {
			await getAuth().api.requestPasswordReset({
				body: { email, redirectTo: '/reset-password' },
				headers: event.request.headers
			});
		} catch (e) {
			if (!(e instanceof APIError)) throw e;
			// Still the same answer for the person asking, but the operator sees why (SI-579).
			console.warn(`[auth] Password reset request failed: ${e.status} ${e.message}`);
		}
		// The same answer whether the account exists or not.
		return { sent: true };
	}
};
