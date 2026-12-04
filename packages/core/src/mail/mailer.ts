// Sending email (SI-564, docs/email.md): through Resend when RESEND_API_KEY and EMAIL_FROM are
// set, else into a folder of JSON files for the e2e tests (EMAIL_OUTBOX), else to the server log,
// so development and tests work without a key. The same pattern as Konbini's mailer.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Email {
	to: string;
	subject: string;
	text: string;
	html: string;
}

export type MailTransport =
	| { kind: 'resend'; apiKey: string; from: string }
	| { kind: 'outbox'; dir: string }
	| { kind: 'log' };

type Env = Record<string, string | undefined>;

export const RESEND_URL = 'https://api.resend.com/emails';

let warned = false;

/**
 * The sender from EMAIL_FROM, trimmed. A value pasted with its quotes (`"Hotaru <a@b.c>"`, which
 * some hosts keep literally) loses them: Resend refuses a quoted sender (SI-579).
 */
function sender(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) return undefined;
	const quoted = /^(["'])(.*)\1$/.exec(trimmed);
	return quoted ? quoted[2]!.trim() || undefined : trimmed;
}

/** What the mailer last did, for the admin (Settings → Accounts, SI-579). Kept in memory only. */
export interface MailHealth {
	/** `resend`: emails reach people. `outbox` or `log`: they don't. */
	transport: MailTransport['kind'];
	/** The sender address Resend is asked to use, without the display name. */
	from: string | null;
	/** When Resend last accepted an email since the server started. */
	lastSentAt: string | null;
	/** The last refusal or failure since the server started, if it came after the last success. */
	lastError: { at: string; message: string } | null;
}

let lastSentAt: string | null = null;
let lastError: MailHealth['lastError'] = null;

/** The mailer's state since the server started: transport, sender, last success and failure. */
export function mailHealth(env: Env = process.env): MailHealth {
	const transport = mailTransport(env);
	return {
		transport: transport.kind,
		from:
			transport.kind === 'resend'
				? (/<([^>]+)>/.exec(transport.from)?.[1] ?? transport.from)
				: null,
		lastSentAt,
		lastError
	};
}

/** Forgets the last success and failure (tests). */
export function resetMailHealth() {
	lastSentAt = null;
	lastError = null;
}

/** Never lets an API key into a log line or the admin screen, even if a body echoes one. */
const redact = (text: string) => text.replace(/re_[A-Za-z0-9_-]+/g, 're_…');

/**
 * Resend's error answer, for people: `403 validation_error: The mail.example.com domain is not
 * verified…`. Resend answers `{ statusCode, name, message }`; anything else is shown cut short.
 */
async function resendError(response: Response): Promise<string> {
	const body = await response.text().catch(() => '');
	let detail = body.slice(0, 300);
	try {
		const parsed = JSON.parse(body) as { name?: unknown; message?: unknown };
		if (typeof parsed.message === 'string')
			detail =
				typeof parsed.name === 'string' ? `${parsed.name}: ${parsed.message}` : parsed.message;
	} catch {
		// Not JSON: the text as it came.
	}
	return redact(`${response.status} ${detail}`.trim());
}

function failed(subject: string, message: string) {
	lastError = { at: new Date().toISOString(), message };
	console.error(`[email] Resend refused "${subject}": ${message}`);
}

/**
 * How email goes out:
 * - `RESEND_API_KEY` and `EMAIL_FROM`: through Resend.
 * - `EMAIL_OUTBOX`: written to that folder as JSON, for tests.
 * - Otherwise: written to the server log, links included, for the operator to pass on.
 */
export function mailTransport(env: Env = process.env): MailTransport {
	const from = sender(env.EMAIL_FROM);
	if (env.RESEND_API_KEY && from) return { kind: 'resend', apiKey: env.RESEND_API_KEY, from };
	if (env.RESEND_API_KEY && !warned) {
		warned = true;
		console.warn('[email] RESEND_API_KEY is set but EMAIL_FROM is not; emails go to the log.');
	}
	if (env.EMAIL_OUTBOX) return { kind: 'outbox', dir: env.EMAIL_OUTBOX };
	return { kind: 'log' };
}

/** Whether emails reach people, rather than the server log. */
export function mailDelivers(env: Env = process.env): boolean {
	return mailTransport(env).kind === 'resend';
}

/**
 * Whether an email sent through this transport goes somewhere a person (or a test) reads it:
 * Resend, or the tests' outbox. Not the server log.
 */
export const transportSends = (transport: MailTransport): boolean => transport.kind !== 'log';

/**
 * Sends one email. Never throws: a failure goes to the log and gives `false`, so a mail provider
 * that's down never breaks the page that sent it. The API key is never logged.
 */
export async function sendEmail(
	email: Email,
	transport: MailTransport = mailTransport(),
	fetcher: typeof fetch = fetch
): Promise<boolean> {
	try {
		switch (transport.kind) {
			case 'resend': {
				const response = await fetcher(RESEND_URL, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${transport.apiKey}`,
						'content-type': 'application/json'
					},
					body: JSON.stringify({
						from: transport.from,
						to: [email.to],
						subject: email.subject,
						text: email.text,
						html: email.html
					}),
					signal: AbortSignal.timeout(15_000)
				});
				if (!response.ok) {
					failed(email.subject, await resendError(response));
					return false;
				}
				const { id } = (await response.json().catch(() => ({}))) as { id?: unknown };
				lastSentAt = new Date().toISOString();
				lastError = null;
				// The id finds the email in Resend's Emails log: delivered, bounced or suppressed.
				console.info(`[email] Resend accepted "${email.subject}" (id ${String(id ?? 'unknown')})`);
				return true;
			}
			case 'outbox': {
				mkdirSync(transport.dir, { recursive: true });
				const name = `${Date.now()}-${crypto.randomUUID()}.json`;
				writeFileSync(join(transport.dir, name), JSON.stringify(email, null, '\t'));
				return true;
			}
			case 'log':
				console.info(`[email] To ${email.to}: ${email.subject}\n${email.text}`);
				return true;
		}
	} catch (error) {
		const message = redact(String(error));
		if (transport.kind === 'resend') lastError = { at: new Date().toISOString(), message };
		console.error(`[email] Sending "${email.subject}" failed: ${message}`);
		return false;
	}
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A short email with one link: plain text, and the same as simple HTML. */
export function linkEmail(input: {
	to: string;
	subject: string;
	intro: string;
	action: string;
	url: string;
	outro: string;
}): Email {
	const { to, subject, intro, action, url, outro } = input;
	return {
		to,
		subject,
		text: `${intro}\n\n${action}: ${url}\n\n${outro}\n`,
		html: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p><p>${escapeHtml(outro)}</p>`
	};
}

/** The email that confirms an address after registering. */
export function verificationEmail(to: string, url: string): Email {
	return linkEmail({
		to,
		subject: 'Confirm your email for Hotaru',
		intro: 'Welcome to Hotaru. Confirm that this is your email address to log in.',
		action: 'Confirm your email',
		url,
		outro: 'The link works for 24 hours. If you didn’t create an account, ignore this email.'
	});
}

/** The email with an invite link (SI-575). */
export function inviteEmail(to: string, url: string, days: number): Email {
	return linkEmail({
		to,
		subject: 'You’re invited to Hotaru',
		intro:
			'You’re invited to Hotaru, a personal news reader. Create your account with this email address.',
		action: 'Create your account',
		url,
		outro: `The link works once, for ${days} days. If you don’t know what this is about, ignore this email.`
	});
}

/** The email with a password reset link. */
export function passwordResetEmail(to: string, url: string): Email {
	return linkEmail({
		to,
		subject: 'Reset your Hotaru password',
		intro: 'Someone asked to reset the password of your Hotaru account.',
		action: 'Choose a new password',
		url,
		outro: 'The link works for one hour. If it wasn’t you, ignore this email: nothing changes.'
	});
}
