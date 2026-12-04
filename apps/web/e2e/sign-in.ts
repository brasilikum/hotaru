import { expect, test, type APIRequestContext } from '@playwright/test';

/**
 * Signs in through Better Auth's email endpoint, not the form. Sign-ins share one rate-limit
 * bucket across the e2e run (5 a minute, no client IP in tests), so when it's used up, this waits
 * as long as the answer says and tries again.
 */
export async function signIn(request: APIRequestContext, email: string, password: string) {
	test.setTimeout(150_000);
	for (let attempt = 1; ; attempt++) {
		const res = await request.post('/api/auth/sign-in/email', { data: { email, password } });
		if (res.status() === 429 && attempt < 4) {
			const seconds = Number(res.headers()['x-retry-after'] ?? res.headers()['retry-after']);
			await new Promise((done) =>
				setTimeout(done, (Number.isFinite(seconds) ? seconds + 1 : 20) * 1000)
			);
			continue;
		}
		expect(res.ok()).toBe(true);
		return;
	}
}
