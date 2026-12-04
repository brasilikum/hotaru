import { QuotaInputError, runtime, setDefaultQuotas } from '@hotaru/core';
import { quotasRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/accounts.ts';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/**
 * Changes the limits of accounts without their own (SI-563). Admins only. A lower limit removes
 * nothing: an account over it can't add more until it's under. docs/accounts.md#quotas
 */
export const PUT: RequestHandler = async ({ request, locals }) => {
	requireAdmin(locals);
	const patch = await readBody(request, quotasRequest);
	try {
		return json({ defaults: setDefaultQuotas(runtime().db, patch) });
	} catch (e) {
		if (e instanceof QuotaInputError) error(400, e.message);
		throw e;
	}
};
