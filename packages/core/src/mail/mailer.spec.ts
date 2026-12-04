import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	mailHealth,
	mailTransport,
	passwordResetEmail,
	RESEND_URL,
	resetMailHealth,
	sendEmail,
	verificationEmail
} from './mailer.ts';

const email = verificationEmail('bo@example.test', 'https://h.test/api/auth/verify-email?token=t');

afterEach(() => {
	vi.restoreAllMocks();
	resetMailHealth();
});

describe('the mailer', () => {
	it('sends through Resend with a key and a sender, else writes to an outbox or the log', () => {
		expect(mailTransport({ RESEND_API_KEY: 're_x', EMAIL_FROM: 'Hotaru <a@b.c>' })).toEqual({
			kind: 'resend',
			apiKey: 're_x',
			from: 'Hotaru <a@b.c>'
		});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(mailTransport({ RESEND_API_KEY: 're_x' }).kind).toBe('log');
		expect(mailTransport({ EMAIL_OUTBOX: '/tmp/x' })).toEqual({ kind: 'outbox', dir: '/tmp/x' });
		expect(mailTransport({})).toEqual({ kind: 'log' });
	});

	it('posts the email to Resend', async () => {
		const calls: [string, RequestInit][] = [];
		const fetcher = (async (url: string, init: RequestInit) => {
			calls.push([url, init]);
			return Response.json({ id: 'm1' });
		}) as typeof fetch;
		const sent = await sendEmail(
			email,
			{ kind: 'resend', apiKey: 're_x', from: 'Hotaru <a@b.c>' },
			fetcher
		);
		expect(sent).toBe(true);
		const [url, init] = calls[0]!;
		expect(url).toBe(RESEND_URL);
		expect(new Headers(init.headers).get('authorization')).toBe('Bearer re_x');
		expect(JSON.parse(String(init.body))).toMatchObject({
			from: 'Hotaru <a@b.c>',
			to: ['bo@example.test'],
			subject: 'Confirm your email for Hotaru'
		});
	});

	it('gives false instead of throwing when Resend refuses or can’t be reached, without the key', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const resend = { kind: 'resend', apiKey: 're_secret', from: 'a@b.c' } as const;
		const refused = (async () => new Response('nope', { status: 422 })) as typeof fetch;
		const down = (async () => {
			throw new Error('offline');
		}) as typeof fetch;
		expect(await sendEmail(email, resend, refused)).toBe(false);
		expect(await sendEmail(email, resend, down)).toBe(false);
		expect(JSON.stringify(errors.mock.calls)).not.toContain('re_secret');
	});

	it('logs Resend’s status and message when it refuses, and shows it as the last error', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const resend = {
			kind: 'resend',
			apiKey: 're_secret',
			from: 'Hotaru <hotaru@mail.example.com>'
		} as const;
		const unverified = (async () =>
			Response.json(
				{
					statusCode: 403,
					name: 'validation_error',
					message: 'The mail.example.com domain is not verified. re_secret'
				},
				{ status: 403 }
			)) as typeof fetch;
		const reset = passwordResetEmail('bo@example.test', 'https://h.test/reset');
		expect(await sendEmail(reset, resend, unverified)).toBe(false);

		const line = String(errors.mock.calls[0]![0]);
		expect(line).toContain('[email] Resend refused "Reset your Hotaru password"');
		expect(line).toContain('403 validation_error: The mail.example.com domain is not verified.');
		expect(line).not.toContain('re_secret');

		const env = { RESEND_API_KEY: 're_secret', EMAIL_FROM: resend.from };
		expect(mailHealth(env)).toMatchObject({
			transport: 'resend',
			from: 'hotaru@mail.example.com',
			lastSentAt: null,
			lastError: { message: expect.stringContaining('domain is not verified') }
		});
		expect(JSON.stringify(mailHealth(env))).not.toContain('re_secret');
	});

	it('logs the Resend id when it accepts an email, and clears the last error', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const resend = { kind: 'resend', apiKey: 're_x', from: 'a@b.c' } as const;
		await sendEmail(
			email,
			resend,
			(async () => new Response('down', { status: 500 })) as typeof fetch
		);
		expect(mailHealth({ RESEND_API_KEY: 're_x', EMAIL_FROM: 'a@b.c' }).lastError).not.toBeNull();

		const ok = (async () => Response.json({ id: 'msg_123' })) as typeof fetch;
		expect(await sendEmail(email, resend, ok)).toBe(true);
		expect(String(info.mock.calls[0]![0])).toContain(
			'Resend accepted "Confirm your email for Hotaru" (id msg_123)'
		);
		const health = mailHealth({ RESEND_API_KEY: 're_x', EMAIL_FROM: 'a@b.c' });
		expect(health.lastError).toBeNull();
		expect(health.lastSentAt).not.toBeNull();
	});

	it('drops quotes around EMAIL_FROM, which Resend would refuse', () => {
		expect(mailTransport({ RESEND_API_KEY: 're_x', EMAIL_FROM: '"Hotaru <a@b.c>"' })).toMatchObject(
			{
				from: 'Hotaru <a@b.c>'
			}
		);
		expect(mailTransport({ RESEND_API_KEY: 're_x', EMAIL_FROM: " 'a@b.c' " })).toMatchObject({
			from: 'a@b.c'
		});
		expect(mailHealth({}).transport).toBe('log');
	});

	it('writes to the outbox and the log', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'hotaru-outbox-'));
		expect(await sendEmail(email, { kind: 'outbox', dir })).toBe(true);
		const [file] = readdirSync(dir);
		expect(JSON.parse(readFileSync(join(dir, file!), 'utf8'))).toMatchObject({
			to: 'bo@example.test'
		});

		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		expect(await sendEmail(email, { kind: 'log' })).toBe(true);
		expect(String(info.mock.calls[0]![0])).toContain('verify-email?token=t');
	});

	it('escapes the HTML', () => {
		const tricky = verificationEmail('a@b.c', 'https://h.test/?a=1&b="2"');
		expect(tricky.html).toContain('&#38;b=&#34;2&#34;');
		expect(tricky.text).toContain('https://h.test/?a=1&b="2"');
	});
});
