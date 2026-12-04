import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth, type Auth } from '../auth/auth.ts';
import { createAccount } from '../auth/users.ts';
import type { Db } from '../db/client.ts';
import { invites, users } from '../db/schema.ts';
import {
	createInvite,
	emailInvite,
	inviteForCode,
	listInvites,
	registerAccount,
	registrationMode,
	registrationModeFromEnv,
	RegistrationError,
	revokeInvite,
	setRegistrationMode
} from './registration.ts';
import { testDb } from './test-db.ts';

const password = 'correct horse battery';
let db: Db;
let auth: Auth;
let adminId: string;

beforeEach(async () => {
	({ db } = testDb());
	auth = createAuth({ db, env: {} });
	adminId = (
		await createAccount(auth, {
			email: 'admin@example.test',
			name: 'Admin',
			password,
			role: 'admin'
		})
	).id;
});

const register = (input: Partial<Parameters<typeof registerAccount>[2]> = {}) =>
	registerAccount(auth, db, { name: 'Bo', email: 'bo@example.test', password, ...input });

const signIn = (email: string) =>
	auth.api.signInEmail({ body: { email, password }, asResponse: true });

const userOf = (email: string) => db.select().from(users).where(eq(users.email, email)).get();

describe('the registration mode', () => {
	it('comes from the environment until an admin chooses one', () => {
		expect(registrationModeFromEnv({})).toBe('off');
		expect(registrationModeFromEnv({ REGISTRATION_ENABLED: 'true' })).toBe('open');
		expect(registrationModeFromEnv({ REGISTRATION_MODE: 'invite' })).toBe('invite');
		expect(registrationModeFromEnv({ REGISTRATION_MODE: 'nonsense' })).toBe('off');
		expect(registrationMode(db, { REGISTRATION_MODE: 'open' })).toBe('open');

		setRegistrationMode(db, 'invite');
		expect(registrationMode(db, { REGISTRATION_MODE: 'open' })).toBe('invite');
	});

	it('refuses everyone while it is off, invite or not', async () => {
		const { code } = createInvite(db, adminId);
		await expect(register({ invite: code })).rejects.toMatchObject({ kind: 'closed' });
		expect(userOf('bo@example.test')).toBeUndefined();
	});
});

describe('invites', () => {
	beforeEach(() => setRegistrationMode(db, 'invite'));

	it('are needed in invite mode, and make an account that can log in at once', async () => {
		await expect(register()).rejects.toMatchObject({ kind: 'invite' });

		const { code, invite } = createInvite(db, adminId);
		expect(inviteForCode(db, code)).toEqual({ email: null });
		const account = await register({ invite: code, username: 'Bo_1' });
		expect(account.verified).toBe(true);
		expect(userOf('bo@example.test')).toMatchObject({
			role: 'user',
			status: 'active',
			username: 'bo_1',
			displayUsername: 'Bo_1'
		});
		expect((await signIn('bo@example.test')).ok).toBe(true);

		const [listed] = listInvites(db);
		expect(listed).toMatchObject({ id: invite.id, status: 'used', usedBy: 'Bo' });
	});

	it('work once', async () => {
		const { code } = createInvite(db, adminId);
		await register({ invite: code });
		await expect(register({ invite: code, email: 'cy@example.test' })).rejects.toMatchObject({
			kind: 'invite'
		});
		expect(inviteForCode(db, code)).toBeNull();
	});

	it('can be used once even when two people try at the same time', async () => {
		const { code } = createInvite(db, adminId);
		const results = await Promise.allSettled([
			register({ invite: code }),
			register({ invite: code, email: 'cy@example.test' })
		]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		expect(db.select().from(users).all()).toHaveLength(2);
	});

	it('are stored as a hash only', () => {
		const { code } = createInvite(db, adminId);
		const [row] = db.select().from(invites).all();
		expect(JSON.stringify(row)).not.toContain(code);
	});

	it('locked to an email work only for it', async () => {
		const { code } = createInvite(db, adminId, { email: 'Bo@Example.test' });
		expect(inviteForCode(db, code)).toEqual({ email: 'bo@example.test' });
		await expect(register({ invite: code, email: 'cy@example.test' })).rejects.toMatchObject({
			kind: 'invite'
		});
		// The refused attempt didn't use it up.
		await register({ invite: code });
		expect(userOf('bo@example.test')).toMatchObject({ emailVerified: true, status: 'active' });
	});

	it('stop working when revoked or expired', async () => {
		const revoked = createInvite(db, adminId);
		revokeInvite(db, revoked.invite.id);
		await expect(register({ invite: revoked.code })).rejects.toMatchObject({ kind: 'invite' });

		const old = createInvite(db, adminId, {}, new Date('2020-01-01'));
		await expect(register({ invite: old.code })).rejects.toMatchObject({ kind: 'invite' });
		expect(listInvites(db).map((i) => i.status)).toEqual(['revoked', 'expired']);
	});

	it('are given back when the account can’t be made', async () => {
		const { code } = createInvite(db, adminId);
		await expect(register({ invite: code, email: 'admin@example.test' })).rejects.toMatchObject({
			kind: 'taken'
		});
		await expect(register({ invite: code, password: 'short' })).rejects.toBeInstanceOf(
			RegistrationError
		);
		expect(inviteForCode(db, code)).not.toBeNull();
	});

	it('refuse an unknown id when revoked', () => {
		expect(() => revokeInvite(db, 'nope')).toThrow(RegistrationError);
	});
});

describe('open registration', () => {
	beforeEach(() => setRegistrationMode(db, 'open'));

	it('makes a pending account that waits for its email to be confirmed', async () => {
		const account = await register();
		expect(account.verified).toBe(false);
		expect(userOf('bo@example.test')).toMatchObject({ status: 'pending', emailVerified: false });
		expect((await signIn('bo@example.test')).ok).toBe(false);
	});

	it('counts an invite for the same address as confirmed', async () => {
		const { code } = createInvite(db, adminId, { email: 'bo@example.test' });
		expect((await register({ invite: code })).verified).toBe(true);
		expect((await signIn('bo@example.test')).ok).toBe(true);
	});

	it('still asks to confirm the email with an invite for anyone', async () => {
		const { code } = createInvite(db, adminId);
		expect((await register({ invite: code })).verified).toBe(false);
	});

	it('checks the form', async () => {
		await expect(register({ name: ' ' })).rejects.toMatchObject({ kind: 'invalid' });
		await expect(register({ email: 'nope' })).rejects.toMatchObject({ kind: 'invalid' });
		await expect(register({ username: 'a b' })).rejects.toMatchObject({ kind: 'invalid' });
		await expect(register({ password: 'short' })).rejects.toMatchObject({ kind: 'invalid' });
		await expect(register({ email: 'ADMIN@example.test' })).rejects.toMatchObject({
			kind: 'taken'
		});
		await register({ username: 'bobo' });
		await expect(register({ email: 'cy@example.test', username: 'BOBO' })).rejects.toMatchObject({
			kind: 'taken'
		});
	});
});

describe('emailing an invite (SI-575)', () => {
	const url = 'https://h.test/register?invite=abc';
	const resend = { kind: 'resend', apiKey: 're_x', from: 'Hotaru <a@b.c>' } as const;

	it('sends the link through Resend', async () => {
		const bodies: Record<string, unknown>[] = [];
		const fetcher = (async (_url: string, init: RequestInit) => {
			bodies.push(JSON.parse(String(init.body)));
			return Response.json({ id: 'm1' });
		}) as typeof fetch;
		expect(await emailInvite('cy@example.test', url, { transport: resend, fetch: fetcher })).toBe(
			true
		);
		expect(bodies[0]).toMatchObject({
			to: ['cy@example.test'],
			subject: 'You’re invited to Hotaru'
		});
		expect(String(bodies[0]!.text)).toContain(url);
		expect(String(bodies[0]!.text)).toContain('14 days');
	});

	it('gives false when Resend refuses it', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const refused = (async () => new Response('nope', { status: 422 })) as typeof fetch;
		expect(await emailInvite('cy@example.test', url, { transport: resend, fetch: refused })).toBe(
			false
		);
		vi.restoreAllMocks();
	});

	it('sends nothing, and logs no link, without Resend', async () => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		expect(await emailInvite('cy@example.test', url, { transport: { kind: 'log' } })).toBe(false);
		expect(info).not.toHaveBeenCalled();
		vi.restoreAllMocks();
	});
});
