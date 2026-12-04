import { error } from '@sveltejs/kit';
import {
	listInvites,
	mailDelivers,
	registrationMode,
	type AccountError,
	type AccountSummary,
	type Db,
	type InviteSummary
} from '@hotaru/core';

/** An account as the API sends it: dates as ISO strings. */
export const accountJson = (account: AccountSummary) => ({
	...account,
	createdAt: account.createdAt.toISOString(),
	lastSeenAt: account.lastSeenAt?.toISOString() ?? null
});

export const accountErrorStatus = (e: AccountError) => (e.kind === 'not_found' ? 404 : 403);

/**
 * Refuses anyone but an admin. The hooks check this for every capability marked `admin` first;
 * each admin route checks again, so a route never depends on the hooks alone.
 */
export function requireAdmin(locals: App.Locals) {
	if (locals.user?.role !== 'admin') error(403, 'Only an admin can do this.');
}

/** An invite as the API sends it: dates as ISO strings. */
export const inviteJson = (invite: InviteSummary) => ({
	...invite,
	createdAt: invite.createdAt.toISOString(),
	expiresAt: invite.expiresAt.toISOString(),
	usedAt: invite.usedAt?.toISOString() ?? null
});

/** Registration as the admin screen shows it (SI-564). */
export function registrationJson(db: Db) {
	return {
		mode: registrationMode(db),
		invites: listInvites(db).map(inviteJson),
		emailDelivers: mailDelivers()
	};
}
