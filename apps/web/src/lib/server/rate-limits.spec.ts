import { describe, expect, it } from 'vitest';
import { API_LIMITS, limitApiCall } from './rate-limits.ts';

describe('API rate limits', () => {
	it('lets a user make as many requests as the limit, then asks them to wait', () => {
		const user = crypto.randomUUID();
		for (let i = 0; i < API_LIMITS.requests.max; i++) {
			expect(limitApiCall(user, undefined)).toBeUndefined();
		}
		const limited = limitApiCall(user, undefined);
		expect(limited?.retryAfterSeconds).toBeGreaterThan(0);
		expect(limited?.retryAfterSeconds).toBeLessThanOrEqual(60);
		// Each user has their own count.
		expect(limitApiCall(crypto.randomUUID(), undefined)).toBeUndefined();
	});

	it('limits fetches, AI calls and jobs more tightly, without slowing down reading', () => {
		const user = crypto.randomUUID();
		for (let i = 0; i < API_LIMITS.expensive.max; i++) {
			expect(limitApiCall(user, { expensive: true })).toBeUndefined();
		}
		expect(limitApiCall(user, { expensive: true })?.message).toMatch(/Try again in 10 minutes/);
		expect(limitApiCall(user, {})).toBeUndefined();
	});
});
