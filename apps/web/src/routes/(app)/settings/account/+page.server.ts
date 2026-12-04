import { quotaUsage, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/**
 * Your account: what it uses against its limits, your data export, and deleting it (SI-563).
 * Export and delete go through /api/v1/me, from the page. docs/accounts.md
 */
export const load: PageServerLoad = ({ locals }) => ({
	usage: quotaUsage(runtime().db, locals.user!.id)
});
