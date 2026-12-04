import { expect, it } from 'vitest';
import { createRateLimiter } from './rate-limit.ts';

it('allows max attempts per window and resets per key', () => {
	let now = 0;
	const limiter = createRateLimiter({ max: 2, windowMs: 1000 }, () => now);
	expect(limiter.hit('a').ok).toBe(true);
	expect(limiter.hit('a').ok).toBe(true);
	now = 400;
	expect(limiter.hit('a')).toMatchObject({ ok: false, retryAfterMs: 600 });
	expect(limiter.hit('b').ok).toBe(true);
	limiter.reset('a');
	expect(limiter.hit('a').ok).toBe(true);
	now = 2000;
	expect(limiter.hit('b').ok).toBe(true);
});

it('gives back an attempt, so only failures use up the limit', () => {
	const limiter = createRateLimiter({ max: 2, windowMs: 1000 }, () => 0);
	for (let i = 0; i < 5; i++) limiter.refund('a', limiter.hit('a'));
	expect(limiter.hit('a').ok).toBe(true);
	expect(limiter.hit('a').ok).toBe(true);
	expect(limiter.hit('a').ok).toBe(false);
});

it('gives nothing back for an attempt from a window that has ended', () => {
	let now = 0;
	const limiter = createRateLimiter({ max: 2, windowMs: 1000 }, () => now);
	const old = limiter.hit('a');
	now = 1000;
	expect(limiter.hit('a').ok).toBe(true);
	expect(limiter.hit('a').ok).toBe(true);
	// A login that started in the old window and succeeds now must not erase a new failure.
	limiter.refund('a', old);
	expect(limiter.hit('a').ok).toBe(false);
});
