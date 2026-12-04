// Who is asking, and whether they may (SI-523, SI-558, SI-563). Kept apart from hooks.server.ts,
// which composes them with Better Auth's handler, so tests can run them without SvelteKit's
// request store (hooks.spec.ts).
import { activeUser, runtime, verifyApiToken } from '@hotaru/core';
import { findCapability, scopeAllows, type CapabilityScope } from '@hotaru/sdk';
import { json } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { getAuth } from './auth.ts';
import { limitApiCall } from './rate-limits.ts';

const isApi = (path: string) => path === '/api' || path.startsWith('/api/');

/** Who is asking: a browser session (cookie) or, for /api, a personal API token. */
export const identity: Handle = async ({ event, resolve }) => {
	event.locals.user = null;
	event.locals.authMethod = null;
	event.locals.tokenScope = null;

	const authorization = event.request.headers.get('authorization');
	if (isApi(event.url.pathname) && authorization?.toLowerCase().startsWith('bearer ')) {
		const token = verifyApiToken(runtime().db, authorization.slice(7).trim());
		const user = token && activeUser(runtime().db, token.userId);
		if (token && user) {
			event.locals.user = user;
			event.locals.authMethod = 'token';
			event.locals.tokenScope = token.scope;
		}
		// A wrong token never falls back to the cookie.
		return resolve(event);
	}

	const session = await getAuth().api.getSession({ headers: event.request.headers });
	const user = session && activeUser(runtime().db, session.user.id);
	if (user) {
		event.locals.user = user;
		event.locals.authMethod = 'session';
	}
	return resolve(event);
};

/**
 * Pages and endpoints anyone may open. Everything else needs a user. The starred feed checks its
 * own secret token (SI-529).
 */
function isPublic(routeId: string | null, path: string) {
	return (
		routeId === '/health' ||
		routeId === '/feeds/starred/[token]' ||
		routeId?.startsWith('/(public)/') ||
		path.startsWith('/api/auth/')
	);
}

/** Why a token may not do something, by what it needs. */
const FORBIDDEN: Record<CapabilityScope, string> = {
	read: 'This token can’t do this.',
	cron: 'This token can’t start work. Create a cron or write token.',
	subscribe: 'This token can’t follow feeds. Create a subscribe or write token.',
	write: 'This token can’t change things. Create a write token.',
	session: 'Only a logged-in browser can do this, not a token.'
};

export const guard: Handle = async ({ event, resolve }) => {
	const { pathname, search } = event.url;
	if (isPublic(event.route.id, pathname)) return resolve(event);

	if (!event.locals.user) {
		if (isApi(pathname)) {
			return json(
				{ error: 'unauthorized', message: 'Log in or send an API token.' },
				{ status: 401, headers: { 'www-authenticate': 'Bearer' } }
			);
		}
		// Returned, not thrown, so outer hooks (the noindex header) still apply.
		return new Response(null, {
			status: 303,
			headers: { location: `/login?redirectTo=${encodeURIComponent(pathname + search)}` }
		});
	}

	// Unknown paths and OPTIONS go on to SvelteKit's 404 or 405.
	if (!event.route.id || event.request.method === 'OPTIONS') return resolve(event);
	const method = event.request.method === 'HEAD' ? 'GET' : event.request.method;
	const capability = findCapability(method, event.route.id);

	// A token may do what its scope allows, as the capability list says (SI-558). A route
	// missing from the list needs a write token; the capability parity test keeps that from
	// happening.
	const { tokenScope, user } = event.locals;
	if (tokenScope) {
		const needed = capability?.scope ?? 'write';
		if (!scopeAllows(tokenScope, needed)) {
			return json({ error: 'forbidden', message: FORBIDDEN[needed] }, { status: 403 });
		}
	}

	// The admin screen's API: admins only (SI-563). Its scope is `session`, so no token gets here.
	if (capability?.admin && user.role !== 'admin') {
		return json({ error: 'forbidden', message: 'Only an admin can do this.' }, { status: 403 });
	}

	// Per-user rate limits on the API (SI-563). Pages aren't counted.
	if (isApi(pathname)) {
		const limited = limitApiCall(user.id, capability);
		if (limited) {
			return json(
				{ error: 'rate_limited', message: limited.message },
				{ status: 429, headers: { 'retry-after': String(limited.retryAfterSeconds) } }
			);
		}
	}
	return resolve(event);
};
