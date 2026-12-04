import { listApiTokens, runtime } from '@hotaru/core';
import type { PageServerLoad } from './$types';

/** Your API tokens. Made and revoked through /api/v1/tokens, from the page. docs/auth.md */
export const load: PageServerLoad = ({ locals }) => ({
	tokens: listApiTokens(runtime().db, locals.user!.id)
});
