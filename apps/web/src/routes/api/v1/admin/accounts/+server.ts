import { defaultQuotas, listAccounts, runtime } from '@hotaru/core';
import { json } from '@sveltejs/kit';
import { accountJson, requireAdmin } from '#lib/server/accounts.ts';
import type { RequestHandler } from './$types';

/** Every account, with what it uses and its limits, and the default limits. Admins only (SI-563). */
export const GET: RequestHandler = ({ locals }) => {
	requireAdmin(locals);
	const { db } = runtime();
	return json({ accounts: listAccounts(db).map(accountJson), defaults: defaultQuotas(db) });
};
