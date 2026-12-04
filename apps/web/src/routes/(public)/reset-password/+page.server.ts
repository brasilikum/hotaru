import { fail, redirect } from '@sveltejs/kit';
import { APIError } from 'better-auth/api';
import { getAuth } from '#lib/server/auth.ts';
import type { Actions, PageServerLoad } from './$types';

// Better Auth's link (/api/auth/reset-password/:token) redirects here with ?token= or ?error=.
export const load: PageServerLoad = ({ url }) => ({
	token: url.searchParams.get('token'),
	invalid: url.searchParams.has('error')
});

export const actions: Actions = {
	default: async ({ request }) => {
		const data = await request.formData();
		const token = String(data.get('token') ?? '');
		const newPassword = String(data.get('password') ?? '');
		try {
			await getAuth().api.resetPassword({ body: { token, newPassword } });
		} catch (e) {
			if (!(e instanceof APIError)) throw e;
			return fail(400, { message: e.body?.message ?? 'The link is invalid or has expired.' });
		}
		redirect(303, '/login?reset');
	}
};
