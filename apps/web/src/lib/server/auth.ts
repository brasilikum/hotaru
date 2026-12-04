import { getRequestEvent } from '$app/server';
import { addressHeader, createAuth, createRateLimiter, runtime, type Auth } from '@hotaru/core';
import { sveltekitCookies } from 'better-auth/svelte-kit';

let auth: Auth | undefined;

/** The Better Auth instance. Created on first use, after the runtime has started. */
export function getAuth(): Auth {
	auth ??= createAuth({ db: runtime().db, plugins: [sveltekitCookies(getRequestEvent)] });
	return auth;
}

const minute = 60_000;

/** Limits for the app's own forms (Better Auth limits only direct calls to /api/auth). */
export const limits = {
	/** Login attempts per client address. */
	loginByAddress: createRateLimiter({ max: 20, windowMs: 15 * minute }),
	/** Login attempts per account, so changing addresses doesn't help either. */
	loginByAccount: createRateLimiter({ max: 5, windowMs: 15 * minute }),
	/** Sign-ups and reset requests per client address. */
	emailByAddress: createRateLimiter({ max: 5, windowMs: 60 * minute })
};

let warnedMissingHeader = false;

/**
 * The client's address, or "unknown" when the proxy header is missing (e.g. local requests).
 * Logs once when that happens: then all clients share one counter. docs/auth.md
 */
export function clientAddress(event: { getClientAddress(): string }) {
	try {
		return event.getClientAddress();
	} catch {
		if (!warnedMissingHeader) {
			warnedMissingHeader = true;
			console.warn(
				`[auth] A request came without the ${addressHeader()} header (ADDRESS_HEADER), so its client address is unknown. Until the reverse proxy sets it, login and registration limits count all clients together. See docs/auth.md#behind-a-reverse-proxy.`
			);
		}
		return 'unknown';
	}
}

export function tooManyAttempts(retryAfterMs: number) {
	const minutes = Math.max(1, Math.ceil(retryAfterMs / minute));
	return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

/** A redirect target from user input: only paths on this site. */
export function safeRedirect(target: string | null | undefined, fallback = '/') {
	return target && target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/\\')
		? target
		: fallback;
}
