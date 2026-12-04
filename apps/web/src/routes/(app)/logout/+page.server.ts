import { removeDevice, runtime } from '@hotaru/core';
import { redirect } from '@sveltejs/kit';
import { getAuth } from '#lib/server/auth.ts';
import { deviceFromCookie, PUSH_DEVICE_COOKIE } from '#lib/server/notifications.ts';
import type { Actions, PageServerLoad } from './$types';

// Logging out changes state, so only a POST does it.
export const load: PageServerLoad = () => redirect(303, '/');

export const actions: Actions = {
	default: async ({ request, cookies, locals }) => {
		// This browser's push notifications belong to the account signing out (SI-583).
		const device = deviceFromCookie(cookies.get(PUSH_DEVICE_COOKIE));
		if (device && locals.user) removeDevice(runtime().db, locals.user.id, device);
		cookies.delete(PUSH_DEVICE_COOKIE, { path: '/' });
		await getAuth().api.signOut({ headers: request.headers });
		redirect(303, '/login');
	}
};
