import { createRateLimiter } from '@hotaru/core';
import type { Capability } from '@hotaru/sdk';

const minute = 60_000;

/**
 * Per-user limits on the API (SI-563), in memory like the login limits (ADR-0001: one process).
 * `requests` counts every API call; it is loose enough for scrolling, which marks items read as
 * they pass. `expensive` counts the calls that fetch other sites, call a model or start work: the
 * capabilities marked `expensive` in packages/sdk/src/capabilities.ts. docs/api.md#rate-limits
 */
export const API_LIMITS = {
	requests: { max: 600, windowMs: minute },
	expensive: { max: 120, windowMs: 10 * minute }
} as const;

const requests = createRateLimiter(API_LIMITS.requests);
const expensive = createRateLimiter(API_LIMITS.expensive);

/**
 * Counts one API call of the user. Undefined when it may go ahead; otherwise how many seconds
 * to wait, and what to tell them.
 */
export function limitApiCall(
	userId: string,
	capability: Pick<Capability, 'expensive'> | undefined
): { retryAfterSeconds: number; message: string } | undefined {
	const all = requests.hit(userId);
	if (!all.ok) {
		return {
			retryAfterSeconds: Math.ceil(all.retryAfterMs / 1000),
			message: 'Too many requests. Slow down a little.'
		};
	}
	if (!capability?.expensive) return undefined;
	const costly = expensive.hit(userId);
	if (costly.ok) return undefined;
	const minutes = Math.max(1, Math.ceil(costly.retryAfterMs / minute));
	return {
		retryAfterSeconds: Math.ceil(costly.retryAfterMs / 1000),
		message: `Too many fetches, AI calls or jobs at once. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`
	};
}
