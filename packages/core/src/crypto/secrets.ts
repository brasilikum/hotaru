// Credentials Hotaru must be able to read back, such as a user's Raindrop token (SI-531), are
// stored encrypted: AES-256-GCM with a key derived from BETTER_AUTH_SECRET. A copy of the
// database alone (a backup, a leaked file) doesn't give the tokens away.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { authSettings } from '../auth/auth.ts';

const VERSION = 'v1';
const IV_BYTES = 12;

/** Raised when a stored secret can't be read: the server secret changed, or the value is broken. */
export class SecretError extends Error {
	constructor(message = 'The stored secret can’t be read. Connect again.') {
		super(message);
		this.name = 'SecretError';
	}
}

/**
 * The encryption key for stored secrets, derived from the server secret (BETTER_AUTH_SECRET by
 * default). Its own key, not the secret itself, so the two uses never share one.
 */
export function secretKey(serverSecret: string = authSettings().secret): Buffer {
	return Buffer.from(hkdfSync('sha256', serverSecret, 'hotaru', 'hotaru:stored-secrets:v1', 32));
}

/** Encrypts a secret for the database: "v1.<iv>.<tag>.<ciphertext>", base64url. */
export function encryptSecret(plain: string, key: Buffer = secretKey()): string {
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	return [VERSION, iv, tag, ciphertext]
		.map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
		.join('.');
}

/** The opposite of encryptSecret(). Throws SecretError when it can't be read with this key. */
export function decryptSecret(stored: string, key: Buffer = secretKey()): string {
	const [version, iv, tag, ciphertext] = stored.split('.');
	if (version !== VERSION || !iv || !tag || ciphertext === undefined) throw new SecretError();
	try {
		const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
		decipher.setAuthTag(Buffer.from(tag, 'base64url'));
		return Buffer.concat([
			decipher.update(Buffer.from(ciphertext, 'base64url')),
			decipher.final()
		]).toString('utf8');
	} catch {
		throw new SecretError();
	}
}
