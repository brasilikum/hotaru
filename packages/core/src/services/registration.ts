// Who may register (SI-564): off (the default), by invite, or open to anyone. An admin switches
// the mode and makes invites on Settings → Accounts. Accounts made here are plain users; only the
// admin CLI makes admins. docs/accounts.md#registration
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { Auth } from '../auth/auth.ts';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { instanceSettings, invites, users } from '../db/schema.ts';
import {
	inviteEmail,
	mailTransport,
	sendEmail,
	transportSends,
	type MailTransport
} from '../mail/mailer.ts';

export const REGISTRATION_MODES = ['off', 'invite', 'open'] as const;
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];

const SETTINGS_KEY = 'registration';
/** How long an invite works. */
export const INVITE_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;

type Env = Record<string, string | undefined>;

/**
 * The mode of an instance whose admin never chose one: REGISTRATION_MODE, or `open` for the older
 * REGISTRATION_ENABLED=true, else `off`.
 */
export function registrationModeFromEnv(env: Env = process.env): RegistrationMode {
	const mode = env.REGISTRATION_MODE?.trim().toLowerCase();
	if ((REGISTRATION_MODES as readonly string[]).includes(mode ?? ''))
		return mode as RegistrationMode;
	return env.REGISTRATION_ENABLED === 'true' ? 'open' : 'off';
}

/** Who may register now: the admin's choice, else the environment's (registrationModeFromEnv). */
export function registrationMode(db: Db, env: Env = process.env): RegistrationMode {
	const row = db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, SETTINGS_KEY))
		.get();
	const mode = (row?.value as { mode?: unknown } | undefined)?.mode;
	return (REGISTRATION_MODES as readonly unknown[]).includes(mode)
		? (mode as RegistrationMode)
		: registrationModeFromEnv(env);
}

export function setRegistrationMode(db: Db, mode: RegistrationMode): RegistrationMode {
	if (!REGISTRATION_MODES.includes(mode)) throw new RegistrationError('invalid', 'Unknown mode.');
	db.insert(instanceSettings)
		.values({ key: SETTINGS_KEY, value: { mode } })
		.onConflictDoUpdate({ target: instanceSettings.key, set: { value: { mode } } })
		.run();
	return mode;
}

export type RegistrationErrorKind = 'closed' | 'invite' | 'invalid' | 'taken' | 'not_found';

export class RegistrationError extends Error {
	readonly kind: RegistrationErrorKind;
	constructor(kind: RegistrationErrorKind, message: string) {
		super(message);
		this.name = 'RegistrationError';
		this.kind = kind;
	}
}

const hashCode = (code: string) => createHash('sha256').update(code.trim()).digest('hex');

const normalizeEmail = (email: string) => email.trim().toLowerCase();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type InviteStatus = 'open' | 'used' | 'expired' | 'revoked';

export interface InviteSummary {
	id: string;
	email: string | null;
	status: InviteStatus;
	createdAt: Date;
	expiresAt: Date;
	usedAt: Date | null;
	/** The name of the account made with it. */
	usedBy: string | null;
}

function statusOf(
	row: { usedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
	now: Date
): InviteStatus {
	if (row.usedAt) return 'used';
	if (row.revokedAt) return 'revoked';
	return row.expiresAt <= now ? 'expired' : 'open';
}

/**
 * Makes an invite. The returned `code` is the only time it is readable: the admin passes the link
 * on. With `email`, only that address may use it, and it counts as confirmed.
 */
export function createInvite(
	db: Db,
	adminId: string,
	input: { email?: string | null } = {},
	now = new Date()
): { code: string; invite: InviteSummary } {
	const email = input.email?.trim() ? normalizeEmail(input.email) : null;
	if (email && !EMAIL.test(email)) throw new RegistrationError('invalid', 'Enter a valid email.');
	const code = randomBytes(24).toString('base64url');
	const row = db
		.insert(invites)
		.values({
			codeHash: hashCode(code),
			email,
			createdBy: adminId,
			expiresAt: new Date(now.getTime() + INVITE_DAYS * DAY_MS),
			createdAt: now
		})
		.returning()
		.get();
	return {
		code,
		invite: {
			id: row.id,
			email: row.email,
			status: 'open',
			createdAt: row.createdAt,
			expiresAt: row.expiresAt,
			usedAt: null,
			usedBy: null
		}
	};
}

/**
 * Emails an invite's link to the address it's for (SI-575). Without Resend (or the tests' outbox)
 * nothing is sent and the link stays out of the server log: the admin passes it on, as before.
 * Never throws. True when the email went out.
 */
export async function emailInvite(
	to: string,
	url: string,
	options: { transport?: MailTransport; fetch?: typeof fetch } = {}
): Promise<boolean> {
	const transport = options.transport ?? mailTransport();
	if (!transportSends(transport)) return false;
	return sendEmail(inviteEmail(to, url, INVITE_DAYS), transport, options.fetch);
}

/** Every invite of the instance, newest first. */
export function listInvites(db: Db, now = new Date(), limit = 100): InviteSummary[] {
	return db
		.select({
			id: invites.id,
			email: invites.email,
			createdAt: invites.createdAt,
			expiresAt: invites.expiresAt,
			usedAt: invites.usedAt,
			revokedAt: invites.revokedAt,
			usedBy: users.name
		})
		.from(invites)
		.leftJoin(users, eq(users.id, invites.usedBy))
		.orderBy(desc(invites.createdAt))
		.limit(limit)
		.all()
		.map(({ revokedAt, ...row }) => ({ ...row, status: statusOf({ ...row, revokedAt }, now) }));
}

/** Revokes an invite that wasn't used yet. A used one stays as it is. */
export function revokeInvite(db: Db, id: string, now = new Date()): void {
	const row = db.select({ id: invites.id }).from(invites).where(eq(invites.id, id)).get();
	if (!row) throw new RegistrationError('not_found', 'No such invite.');
	db.update(invites)
		.set({ revokedAt: now })
		.where(and(eq(invites.id, id), isNull(invites.usedAt), isNull(invites.revokedAt)))
		.run();
}

/** What the registration page shows for an invite code: whether it works, and its email. */
export function inviteForCode(
	db: Db,
	code: string,
	now = new Date()
): { email: string | null } | null {
	if (!code.trim()) return null;
	const row = db
		.select()
		.from(invites)
		.where(eq(invites.codeHash, hashCode(code)))
		.get();
	if (!row || statusOf(row, now) !== 'open') return null;
	return { email: row.email };
}

export interface Registration {
	name: string;
	email: string;
	username?: string;
	password: string;
	/** Needed when the mode is `invite`; optional when it's `open`. */
	invite?: string;
}

export interface RegisteredAccount {
	userId: string;
	email: string;
	/** False: the account waits (status `pending`) until its email is confirmed. */
	verified: boolean;
}

const USERNAME = /^[a-z0-9_.]{3,30}$/;

/**
 * Creates an account from the registration form, as the mode allows (SI-564):
 * - `off`: refused, invite or not.
 * - `invite`: needs an open invite. The account can log in at once.
 * - `open`: anyone. The account waits for its email to be confirmed, unless it came with an
 *   invite for its address.
 * An invite is used up in the same step, so two people can't use one link.
 */
export async function registerAccount(
	auth: Auth,
	db: Db,
	input: Registration,
	now = new Date()
): Promise<RegisteredAccount> {
	const mode = registrationMode(db);
	if (mode === 'off') throw new RegistrationError('closed', 'Registration is closed.');

	const name = input.name.trim();
	const email = normalizeEmail(input.email);
	const username = input.username?.trim() || undefined;
	if (!name || name.length > 100) throw new RegistrationError('invalid', 'Enter your name.');
	if (!EMAIL.test(email) || email.length > 254)
		throw new RegistrationError('invalid', 'Enter a valid email.');
	if (username && !USERNAME.test(username.toLowerCase()))
		throw new RegistrationError(
			'invalid',
			'A username has 3 to 30 letters, digits, dots or underscores.'
		);

	const ctx = await auth.$context;
	const { minPasswordLength, maxPasswordLength } = ctx.password.config;
	if (input.password.length < minPasswordLength || input.password.length > maxPasswordLength)
		throw new RegistrationError(
			'invalid',
			`The password needs ${minPasswordLength} to ${maxPasswordLength} characters.`
		);

	const code = input.invite?.trim();
	if (mode === 'invite' && !code)
		throw new RegistrationError('invite', 'Registration needs an invite.');

	const taken = db
		.select({ email: users.email, username: users.username })
		.from(users)
		.where(
			username
				? sql`${users.email} = ${email} or ${users.username} = ${username.toLowerCase()}`
				: eq(users.email, email)
		)
		.all();
	if (taken.some((row) => row.email === email))
		throw new RegistrationError('taken', 'An account with this email exists already.');
	if (taken.length) throw new RegistrationError('taken', 'This username is taken.');

	// Claim the invite first, so a second use of the same link fails here.
	let inviteId: string | undefined;
	let inviteEmail: string | null = null;
	if (code) {
		const claimed = db.transaction((tx) => {
			const row = tx
				.select()
				.from(invites)
				.where(eq(invites.codeHash, hashCode(code)))
				.get();
			if (!row || statusOf(row, now) !== 'open') return null;
			if (row.email && row.email !== email) return { mismatch: true as const };
			tx.update(invites).set({ usedAt: now }).where(eq(invites.id, row.id)).run();
			return { id: row.id, email: row.email };
		}, IMMEDIATE);
		if (!claimed)
			throw new RegistrationError('invite', 'This invite has been used, revoked, or has expired.');
		if ('mismatch' in claimed)
			throw new RegistrationError('invite', 'This invite is for another email address.');
		inviteId = claimed.id;
		inviteEmail = claimed.email;
	}

	// Confirming the email is needed only where anyone may register; an invite for this address
	// already proves it.
	const verified = mode !== 'open' || inviteEmail === email;
	try {
		const hash = await ctx.password.hash(input.password);
		const user = await ctx.internalAdapter.createUser(
			{
				email,
				name,
				emailVerified: inviteEmail === email,
				username: username?.toLowerCase(),
				displayUsername: username,
				role: 'user',
				status: verified ? 'active' : 'pending'
			},
			{ method: 'registration' }
		);
		await ctx.internalAdapter.linkAccount({
			userId: user.id,
			providerId: 'credential',
			accountId: user.id,
			password: hash
		});
		if (inviteId) db.update(invites).set({ usedBy: user.id }).where(eq(invites.id, inviteId)).run();
		return { userId: user.id, email, verified };
	} catch (error) {
		// Give the invite back: nothing was made with it.
		if (inviteId)
			db.update(invites)
				.set({ usedAt: null })
				.where(and(eq(invites.id, inviteId), isNull(invites.usedBy)))
				.run();
		throw error;
	}
}

/**
 * A pending account whose email was confirmed may log in: called when Better Auth marks the email
 * verified. A suspended account stays suspended.
 */
export function activateVerified(db: Db, userId: string): void {
	db.update(users)
		.set({ status: 'active' })
		.where(and(eq(users.id, userId), eq(users.status, 'pending'), eq(users.emailVerified, true)))
		.run();
}

/**
 * The account an email or username names, when it waits for its email to be confirmed (open
 * registration): for the login form, which then sends a new link.
 */
export function unconfirmedAccount(
	db: Db,
	identifier: string
): { id: string; email: string } | null {
	const key = identifier.trim().toLowerCase();
	const user = db
		.select({ id: users.id, email: users.email })
		.from(users)
		.where(
			and(
				sql`(${users.email} = ${key} or ${users.username} = ${key})`,
				eq(users.status, 'pending'),
				eq(users.emailVerified, false)
			)
		)
		.get();
	return user ?? null;
}
