import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { apiTokens, users } from '../db/schema.ts';
import { createApiToken, listApiTokens, revokeApiToken, verifyApiToken } from './api-tokens.ts';
import { createUser, testDb } from './test-db.ts';

let db: Db;
let alice: string;
let bob: string;

beforeEach(() => {
	({ db } = testDb());
	alice = createUser(db, 'alice');
	bob = createUser(db, 'bob');
});

describe('API tokens', () => {
	it('stores only a hash and identifies the owner', () => {
		const { token, record } = createApiToken(db, alice, { name: 'CLI', scope: 'write' });
		expect(token).toMatch(/^hotaru_[\w-]{43}$/);
		expect(record.prefix).toBe(token.slice(0, 13));
		expect(JSON.stringify(db.select().from(apiTokens).all())).not.toContain(token);
		expect(verifyApiToken(db, token)).toEqual({
			tokenId: record.id,
			userId: alice,
			scope: 'write'
		});
		expect(verifyApiToken(db, token + 'x')).toBeNull();
		expect(verifyApiToken(db, 'Bearer nonsense')).toBeNull();
	});

	it('rejects expired tokens and tokens of inactive users', () => {
		const now = new Date('2026-11-12T12:00:00Z');
		const expired = createApiToken(db, alice, { name: 'old', expiresAt: now });
		expect(verifyApiToken(db, expired.token, now)).toBeNull();

		const { token } = createApiToken(db, bob, { name: 'x' });
		db.update(users).set({ status: 'suspended' }).where(eq(users.id, bob)).run();
		expect(verifyApiToken(db, token)).toBeNull();
	});

	it('lists and revokes only the user’s own tokens', () => {
		const { record } = createApiToken(db, alice, { name: 'CLI' });
		createApiToken(db, bob, { name: 'Bob' });
		expect(listApiTokens(db, alice).map((t) => t.name)).toEqual(['CLI']);
		expect(revokeApiToken(db, bob, record.id)).toBe(false);
		expect(revokeApiToken(db, alice, record.id)).toBe(true);
		expect(listApiTokens(db, alice)).toEqual([]);
	});

	it('records when a token was last used', () => {
		const { token, record } = createApiToken(db, alice, { name: 'CLI' });
		const now = new Date('2026-11-12T12:00:00Z');
		verifyApiToken(db, token, now);
		expect(listApiTokens(db, alice).find((t) => t.id === record.id)?.lastUsedAt).toEqual(now);
	});
});
