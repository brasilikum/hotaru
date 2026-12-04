import { defaultQuotas, listAccounts, mailHealth, runtime } from '@hotaru/core';
import { registrationJson } from '#lib/server/accounts.ts';
import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/**
 * The admin screen (SI-563): every account with what it uses, suspending, limits and deleting.
 * Changes go through /api/v1/admin, from the page. Others get a 404, so the page doesn't show
 * itself to them. docs/accounts.md
 */
export const load: PageServerLoad = ({ locals }) => {
	if (locals.user?.role !== 'admin') error(404, 'Not found');
	const { db } = runtime();
	return {
		accounts: listAccounts(db),
		defaults: defaultQuotas(db),
		me: locals.user.id,
		registration: registrationJson(db),
		// What the mailer last did since the server started (SI-579): only here, for admins.
		mail: mailHealth()
	};
};
