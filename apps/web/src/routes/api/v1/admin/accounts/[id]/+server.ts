import {
	AccountError,
	deleteAccount,
	getAccount,
	QuotaInputError,
	runtime,
	setAccountStatus,
	setQuotaOverrides
} from '@hotaru/core';
import { adminAccountPatchRequest } from '@hotaru/sdk';
import { error, json } from '@sveltejs/kit';
import { accountErrorStatus, accountJson, requireAdmin } from '#lib/server/accounts.ts';
import { readBody } from '#lib/server/body.ts';
import type { RequestHandler } from './$types';

/**
 * Suspends or reactivates an account, or sets its own limits (null: the default again). Admins
 * only (SI-563). 403 when it would lock out the last admin, or yourself.
 */
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	requireAdmin(locals);
	const patch = await readBody(request, adminAccountPatchRequest);
	const { db } = runtime();
	try {
		getAccount(db, params.id);
		// The status first: when it's refused, the limits stay as they were too.
		if (patch.status) setAccountStatus(db, locals.user!.id, params.id, patch.status);
		if (patch.limits) setQuotaOverrides(db, params.id, patch.limits);
		return json({ account: accountJson(getAccount(db, params.id)) });
	} catch (e) {
		if (e instanceof AccountError) error(accountErrorStatus(e), e.message);
		if (e instanceof QuotaInputError) error(400, e.message);
		throw e;
	}
};

/**
 * Deletes an account and everything it owns. Admins only. 403 for the last admin, and for your
 * own account: that's Settings → Account, which asks for the password.
 */
export const DELETE: RequestHandler = ({ params, locals }) => {
	requireAdmin(locals);
	if (params.id === locals.user!.id) {
		error(403, 'Delete your own account under Settings → Account, with your password.');
	}
	try {
		deleteAccount(runtime().db, params.id);
	} catch (e) {
		if (e instanceof AccountError) error(accountErrorStatus(e), e.message);
		throw e;
	}
	return new Response(null, { status: 204 });
};
