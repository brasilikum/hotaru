import { QuotaError } from '@hotaru/core';
import { error } from '@sveltejs/kit';

/**
 * Answers 403 with the reason when an account reached a quota (SI-563): too many sources, too
 * much storage, or a budget above its limit. Other errors pass on unchanged.
 */
export function refuseOverQuota(e: unknown) {
	if (e instanceof QuotaError) error(403, e.message);
}
