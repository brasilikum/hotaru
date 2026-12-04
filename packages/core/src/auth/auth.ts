// Better Auth, set up as in ADR-0003. SvelteKit-specific parts (cookies, the request handler) are
// added by apps/web, so this file stays free of SvelteKit imports.
import { betterAuth, type BetterAuthPlugin } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { username } from 'better-auth/plugins/username';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import * as schema from '../db/schema.ts';
import { passwordResetEmail, sendEmail, verificationEmail, type Email } from '../mail/mailer.ts';
import { activateVerified } from '../services/registration.ts';

const DEV_SECRET = 'hotaru-development-secret-not-for-production';
const DEV_URL = 'http://localhost:5173';

export interface AuthOptions {
	db: Db;
	/** Public URL of the app. Default: BETTER_AUTH_URL, then ORIGIN, then the dev server. */
	baseURL?: string;
	/** Default: BETTER_AUTH_SECRET. Required in production. */
	secret?: string;
	/**
	 * Sends the password reset and email confirmation emails. Default: the mailer (Resend, or the
	 * server log without RESEND_API_KEY, docs/email.md).
	 */
	sendEmail?: (email: Email) => Promise<unknown>;
	/** Framework plugins, e.g. sveltekitCookies from apps/web. */
	plugins?: BetterAuthPlugin[];
	env?: Record<string, string | undefined>;
}

export interface AuthSettings {
	baseURL: string;
	secret: string;
}

/** Reads and checks the auth settings. Throws in production when the secret or URL is missing. */
export function authSettings(
	options: Pick<AuthOptions, 'baseURL' | 'secret' | 'env'> = {}
): AuthSettings {
	const env = options.env ?? process.env;
	const production = env.NODE_ENV === 'production';
	const secret = options.secret ?? env.BETTER_AUTH_SECRET;
	const baseURL = options.baseURL ?? env.BETTER_AUTH_URL ?? env.ORIGIN;

	if (production && (!secret || secret.length < 32)) {
		throw new Error('BETTER_AUTH_SECRET must be set to at least 32 characters in production.');
	}
	if (production && !baseURL) {
		throw new Error('BETTER_AUTH_URL (or ORIGIN) must be set in production.');
	}
	return { secret: secret ?? DEV_SECRET, baseURL: baseURL ?? DEV_URL };
}

/**
 * The request header with the client's address, set by the reverse proxy: ADDRESS_HEADER, as for
 * adapter-node, so both read the same one. Default `x-real-ip` (Traefik, as in Coolify, sets it).
 * docs/auth.md#behind-a-reverse-proxy
 */
export function addressHeader(env: Record<string, string | undefined> = process.env): string {
	return env.ADDRESS_HEADER?.trim().toLowerCase() || 'x-real-ip';
}

export function createAuth(options: AuthOptions) {
	const settings = authSettings(options);
	const { db } = options;
	const send = options.sendEmail ?? ((email: Email) => sendEmail(email));

	return betterAuth({
		appName: 'Hotaru',
		baseURL: settings.baseURL,
		secret: settings.secret,
		database: drizzleAdapter(db, { provider: 'sqlite', schema, usePlural: true }),
		emailAndPassword: {
			enabled: true,
			// Accounts are made by the registration form (services/registration.ts), which checks the
			// mode and the invite, and by the admin CLI: never by a direct call to /api/auth/sign-up.
			disableSignUp: true,
			minPasswordLength: 12,
			revokeSessionsOnPasswordReset: true,
			sendResetPassword: async ({ user, url }) => {
				await send(passwordResetEmail(user.email, url));
			}
		},
		emailVerification: {
			// Sent by the registration form for open registration, and again from the login form.
			sendOnSignUp: false,
			autoSignInAfterVerification: false,
			expiresIn: 60 * 60 * 24,
			sendVerificationEmail: async ({ user, url }) => {
				await send(verificationEmail(user.email, url));
			}
		},
		user: {
			additionalFields: {
				// input: false — nobody can make themselves an admin through sign-up.
				role: { type: 'string', required: false, defaultValue: 'user', input: false },
				status: { type: 'string', required: false, defaultValue: 'active', input: false }
			}
		},
		session: {
			expiresIn: 60 * 60 * 24 * 30,
			updateAge: 60 * 60 * 24
		},
		databaseHooks: {
			user: {
				update: {
					// A confirmed email lets a pending account (open registration) log in.
					after: async (user) => {
						if (user.emailVerified) activateVerified(db, user.id);
					}
				}
			},
			session: {
				create: {
					// Only active users get a session (pending and suspended ones can't log in).
					before: async (session) => {
						const user = db
							.select({ status: schema.users.status })
							.from(schema.users)
							.where(eq(schema.users.id, session.userId))
							.get();
						return user?.status === 'active';
					}
				}
			}
		},
		rateLimit: {
			// Covers direct calls to /api/auth/*. The app's own forms have their own limit
			// (rate-limit.ts), because server-side calls skip this one.
			enabled: true,
			window: 60,
			max: 60,
			customRules: {
				'/sign-in/email': { window: 60, max: 5 },
				'/sign-in/username': { window: 60, max: 5 },
				'/sign-up/email': { window: 3600, max: 5 },
				'/request-password-reset': { window: 3600, max: 5 },
				'/send-verification-email': { window: 3600, max: 5 }
			}
		},
		advanced: {
			// The proxy sets this header to the client address and overwrites what a client sends.
			ipAddress: { ipAddressHeaders: [addressHeader(options.env ?? process.env)] }
		},
		telemetry: { enabled: false },
		plugins: [username(), ...(options.plugins ?? [])]
	});
}

export type Auth = ReturnType<typeof createAuth>;
