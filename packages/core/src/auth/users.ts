// Account management outside of sign-up: the admin CLI (scripts/user.ts) and tests use these.
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { accounts, users, type USER_ROLES } from '../db/schema.ts';
import type { Auth } from './auth.ts';

export interface NewAccount {
	email: string;
	name: string;
	username?: string;
	password: string;
	role?: (typeof USER_ROLES)[number];
}

async function hashPassword(auth: Auth, password: string) {
	const ctx = await auth.$context;
	const { minPasswordLength, maxPasswordLength } = ctx.password.config;
	if (password.length < minPasswordLength || password.length > maxPasswordLength) {
		throw new Error(`The password needs ${minPasswordLength} to ${maxPasswordLength} characters.`);
	}
	return { ctx, hash: await ctx.password.hash(password) };
}

/** Creates a user who can log in with email (or username) and password, even with sign-up off. */
export async function createAccount(auth: Auth, account: NewAccount) {
	const { ctx, hash } = await hashPassword(auth, account.password);
	const email = account.email.trim().toLowerCase();
	if (await ctx.internalAdapter.findUserByEmail(email)) {
		throw new Error(`A user with the email ${email} exists already.`);
	}
	const user = await ctx.internalAdapter.createUser(
		{
			email,
			name: account.name,
			emailVerified: true,
			username: account.username?.trim().toLowerCase(),
			displayUsername: account.username?.trim(),
			role: account.role ?? 'user',
			status: 'active'
		},
		{ method: 'admin' }
	);
	await ctx.internalAdapter.linkAccount({
		userId: user.id,
		providerId: 'credential',
		accountId: user.id,
		password: hash
	});
	return user;
}

/**
 * Sets a new password and ends the user's sessions. A user without a password account (one
 * whose creation was cut short between its two writes) gets one, so this also repairs it.
 */
export async function setPassword(auth: Auth, db: Db, email: string, password: string) {
	const { ctx, hash } = await hashPassword(auth, password);
	const user = db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, email.trim().toLowerCase()))
		.get();
	if (!user) throw new Error(`No user with the email ${email}.`);
	const credential = db
		.select({ id: accounts.id })
		.from(accounts)
		.where(and(eq(accounts.userId, user.id), eq(accounts.providerId, 'credential')))
		.get();
	if (credential) {
		await ctx.internalAdapter.updatePassword(user.id, hash);
	} else {
		await ctx.internalAdapter.linkAccount({
			userId: user.id,
			providerId: 'credential',
			accountId: user.id,
			password: hash
		});
	}
	await ctx.internalAdapter.deleteUserSessions(user.id);
	return user;
}

export function findUserByEmail(db: Db, email: string) {
	return db
		.select({ id: users.id, email: users.email })
		.from(users)
		.where(eq(users.email, email.trim().toLowerCase()))
		.get();
}

/** The public profile of an active user, or undefined. */
export function activeUser(db: Db, userId: string) {
	return db
		.select({
			id: users.id,
			name: users.name,
			email: users.email,
			username: users.displayUsername,
			role: users.role
		})
		.from(users)
		.where(and(eq(users.id, userId), eq(users.status, 'active')))
		.get();
}

export type UserProfile = NonNullable<ReturnType<typeof activeUser>>;

/**
 * Whether the password is the user's, e.g. before they delete their account (SI-563). False for a
 * user without a password.
 */
export async function checkPassword(auth: Auth, db: Db, userId: string, password: string) {
	const credential = db
		.select({ password: accounts.password })
		.from(accounts)
		.where(and(eq(accounts.userId, userId), eq(accounts.providerId, 'credential')))
		.get();
	if (!credential?.password) return false;
	const ctx = await auth.$context;
	return ctx.password.verify({ hash: credential.password, password });
}
