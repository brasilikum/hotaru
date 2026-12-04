// The server's VAPID key pair for Web Push (SI-583): push services accept a push only when it is
// signed with the key the browser subscribed with. Made on first use and kept in the database, so
// a self-hosted instance needs no setup. Optional env vars supply keys instead.
// docs/notifications.md#self-hosting
import { eq } from 'drizzle-orm';
import webpush from 'web-push';
import type { Db } from '../db/client.ts';
import { instanceSettings } from '../db/schema.ts';
import { decryptSecret, encryptSecret } from '../crypto/secrets.ts';

const SETTINGS_KEY = 'vapid';

export interface VapidKeys {
	/** The public key, base64url: the browser subscribes with it (applicationServerKey). */
	publicKey: string;
	privateKey: string;
	/** Who runs the server, for the push services: a mailto: or https: address. */
	subject: string;
	/** Where the keys come from. */
	from: 'env' | 'database';
}

type Env = Record<string, string | undefined>;

interface StoredKeys {
	publicKey: string;
	/** Encrypted like other stored secrets (crypto/secrets.ts). */
	privateKey: string;
}

/** When neither VAPID_SUBJECT nor an https ORIGIN says who runs the server: the project's page. */
export const FALLBACK_VAPID_SUBJECT = 'https://github.com/kogakure/hotaru';

/**
 * Whether Apple's push service takes this as the JWT's `sub`: a mailto: address on a real domain
 * or an https URL, not localhost. Apple answers 403 BadJwtToken otherwise (tested: a
 * mailto: on `.invalid` fails, an https origin and a mailto: on a real domain pass). FCM takes
 * anything, which hides the problem until an Apple device subscribes.
 */
export function validVapidSubject(subject: string): boolean {
	if (subject.startsWith('mailto:')) {
		const domain = subject.slice('mailto:'.length).split('@')[1]?.toLowerCase() ?? '';
		return (
			/^[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(subject.slice('mailto:'.length)) &&
			!/\.(invalid|localhost|local|test|example)$/.test(domain) &&
			domain !== 'localhost'
		);
	}
	try {
		const url = new URL(subject);
		return (
			url.protocol === 'https:' &&
			url.hostname !== 'localhost' &&
			!/\.(invalid|localhost|local|test)$/.test(url.hostname) &&
			url.hostname.includes('.')
		);
	} catch {
		return false;
	}
}

/**
 * The subject the push services see: VAPID_SUBJECT when Apple takes it, else the instance's
 * https address (ORIGIN, then BETTER_AUTH_URL), else the project's page. Never a placeholder that
 * Apple refuses.
 */
export function vapidSubject(
	env: Env = process.env,
	log: (message: string) => void = console.warn
): string {
	const own = env.VAPID_SUBJECT?.trim();
	if (own) {
		if (validVapidSubject(own)) return own;
		log(
			`[push] VAPID_SUBJECT "${own}" isn’t a mailto: address on a real domain or an https URL; Apple refuses it. Using the instance’s address instead.`
		);
	}
	for (const candidate of [env.ORIGIN, env.BETTER_AUTH_URL]) {
		const value = candidate?.trim();
		if (!value) continue;
		try {
			const origin = new URL(value).origin;
			if (validVapidSubject(origin)) return origin;
		} catch {
			// Not a URL: the next one.
		}
	}
	return FALLBACK_VAPID_SUBJECT;
}

/**
 * The key pair: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY when both are set, else the stored pair,
 * made and stored on the first call. A stored pair that can't be read any more (the server secret
 * changed) is replaced: devices then subscribe again (docs/notifications.md).
 */
export function vapidKeys(db: Db, env: Env = process.env, log = console.warn): VapidKeys {
	const subject = vapidSubject(env);
	const publicKey = env.VAPID_PUBLIC_KEY?.trim();
	const privateKey = env.VAPID_PRIVATE_KEY?.trim();
	if (publicKey && privateKey) return { publicKey, privateKey, subject, from: 'env' };

	const stored = readStored(db);
	if (stored) {
		try {
			return {
				publicKey: stored.publicKey,
				privateKey: decryptSecret(stored.privateKey),
				subject,
				from: 'database'
			};
		} catch {
			log(
				'[push] The stored VAPID key can’t be read (was BETTER_AUTH_SECRET changed?). Making a new one; devices subscribe again.'
			);
			db.delete(instanceSettings).where(eq(instanceSettings.key, SETTINGS_KEY)).run();
		}
	}
	const fresh = webpush.generateVAPIDKeys();
	// Another request may have stored a pair meanwhile: the first one stays, and both use it.
	db.insert(instanceSettings)
		.values({
			key: SETTINGS_KEY,
			value: { publicKey: fresh.publicKey, privateKey: encryptSecret(fresh.privateKey) }
		})
		.onConflictDoNothing()
		.run();
	const kept = readStored(db)!;
	return {
		publicKey: kept.publicKey,
		privateKey:
			kept.publicKey === fresh.publicKey ? fresh.privateKey : decryptSecret(kept.privateKey),
		subject,
		from: 'database'
	};
}

function readStored(db: Db): StoredKeys | undefined {
	const row = db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, SETTINGS_KEY))
		.get();
	const value = row?.value as Partial<StoredKeys> | undefined;
	return typeof value?.publicKey === 'string' && typeof value.privateKey === 'string'
		? { publicKey: value.publicKey, privateKey: value.privateKey }
		: undefined;
}
