export interface RateLimitRule {
	/** Attempts allowed per window. */
	max: number;
	windowMs: number;
}

export interface RateLimitResult {
	ok: boolean;
	/** When the key may try again, if not ok. */
	retryAfterMs: number;
	/** The window this attempt was counted in, for refund(). */
	window: number;
}

/**
 * A fixed-window counter in memory. Enough for one process (ADR-0001); it resets on restart.
 * Used for the login and password-reset forms, which call Better Auth server-side and so bypass
 * its own HTTP rate limit.
 */
export function createRateLimiter(rule: RateLimitRule, clock: () => number = Date.now) {
	const windows = new Map<string, { start: number; count: number }>();

	function sweep(now: number) {
		if (windows.size < 1000) return;
		for (const [key, w] of windows) if (now - w.start >= rule.windowMs) windows.delete(key);
	}

	return {
		/** Counts an attempt for the key. */
		hit(key: string): RateLimitResult {
			const now = clock();
			sweep(now);
			let w = windows.get(key);
			if (!w || now - w.start >= rule.windowMs) {
				w = { start: now, count: 0 };
				windows.set(key, w);
			}
			w.count++;
			return w.count <= rule.max
				? { ok: true, retryAfterMs: 0, window: w.start }
				: { ok: false, retryAfterMs: w.start + rule.windowMs - now, window: w.start };
		},
		/**
		 * Gives back the attempt `hit` counted, e.g. after a successful login, so only failures use
		 * up the limit. Only someone who knows the password gets it back. An attempt from a window
		 * that has ended gives nothing back, so it can't erase failures counted in the next one.
		 */
		refund(key: string, attempt: RateLimitResult) {
			const w = windows.get(key);
			if (w && w.start === attempt.window && w.count > 0) w.count--;
		},
		/** Forgets the key, e.g. after a successful login. */
		reset(key: string) {
			windows.delete(key);
		}
	};
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;
