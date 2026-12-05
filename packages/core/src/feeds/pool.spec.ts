import { describe, expect, it } from 'vitest';
import { HostPool, poolLimitsFromEnv } from './pool.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `urls` through the pool and records the highest parallelism, overall and per host. */
async function measure(pool: HostPool, urls: string[], taskMs = 20) {
	let active = 0;
	let peak = 0;
	const perHost = new Map<string, number>();
	const peakPerHost = new Map<string, number>();
	const starts: Array<{ host: string; at: number }> = [];
	await Promise.all(
		urls.map((url) =>
			pool.run(url, async () => {
				const host = new URL(url).hostname;
				starts.push({ host, at: Date.now() });
				active++;
				perHost.set(host, (perHost.get(host) ?? 0) + 1);
				peak = Math.max(peak, active);
				peakPerHost.set(host, Math.max(peakPerHost.get(host) ?? 0, perHost.get(host)!));
				await sleep(taskMs);
				active--;
				perHost.set(host, perHost.get(host)! - 1);
			})
		)
	);
	return { peak, peakPerHost, starts };
}

describe('HostPool', () => {
	it('limits parallel fetches overall and per host', async () => {
		const pool = new HostPool({ concurrency: 4, perHost: 2, hostSpacingMs: 0 });
		const urls = [
			...Array.from({ length: 6 }, (_, i) => `https://a.test/${i}`),
			...Array.from({ length: 6 }, (_, i) => `https://b.test/${i}`),
			...Array.from({ length: 6 }, (_, i) => `https://c.test/${i}`)
		];
		const { peak, peakPerHost } = await measure(pool, urls);
		expect(peak).toBe(4);
		expect(Math.max(...peakPerHost.values())).toBe(2);
	});

	it('treats www.example.com and example.com as one host', async () => {
		const pool = new HostPool({ concurrency: 10, perHost: 1, hostSpacingMs: 0 });
		let active = 0;
		let peak = 0;
		await Promise.all(
			['https://www.a.test/1', 'https://a.test/2'].map((url) =>
				pool.run(url, async () => {
					peak = Math.max(peak, ++active);
					await sleep(10);
					active--;
				})
			)
		);
		expect(peak).toBe(1);
	});

	it('spaces out requests to the same host', async () => {
		const pool = new HostPool({ concurrency: 10, perHost: 10, hostSpacingMs: 40 });
		const { starts } = await measure(
			pool,
			['https://a.test/1', 'https://a.test/2', 'https://a.test/3'],
			1
		);
		const gaps = starts.slice(1).map((s, i) => s.at - starts[i]!.at);
		for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(35);
	});

	it('holds a paused host back without blocking others', async () => {
		const pool = new HostPool({ concurrency: 10, perHost: 2, hostSpacingMs: 0 });
		pool.pauseHost('https://a.test/', 80);
		expect(pool.pausedUntil('https://a.test/x')).toBeInstanceOf(Date);
		const started = Date.now();
		const order: string[] = [];
		await Promise.all([
			pool.run('https://a.test/1', async () => void order.push(`a ${Date.now() - started}`)),
			pool.run('https://b.test/1', async () => void order.push(`b ${Date.now() - started}`))
		]);
		expect(order[0]).toMatch(/^b /);
		expect(Number(order[1]!.split(' ')[1])).toBeGreaterThanOrEqual(70);
	});

	it('passes results and errors through', async () => {
		const pool = new HostPool();
		await expect(pool.run('https://a.test/', async () => 42)).resolves.toBe(42);
		await expect(
			pool.run('https://a.test/', async () => {
				throw new Error('boom');
			})
		).rejects.toThrow('boom');
	});
});

describe('poolLimitsFromEnv', () => {
	it('reads FETCH_CONCURRENCY and clamps it to 1–100', () => {
		expect(poolLimitsFromEnv({})).toEqual({});
		expect(poolLimitsFromEnv({ FETCH_CONCURRENCY: '' })).toEqual({});
		expect(poolLimitsFromEnv({ FETCH_CONCURRENCY: 'soon' })).toEqual({});
		expect(poolLimitsFromEnv({ FETCH_CONCURRENCY: '30' })).toEqual({ concurrency: 30 });
		expect(poolLimitsFromEnv({ FETCH_CONCURRENCY: '2.6' })).toEqual({ concurrency: 3 });
		expect(poolLimitsFromEnv({ FETCH_CONCURRENCY: '0' })).toEqual({ concurrency: 1 });
		expect(poolLimitsFromEnv({ FETCH_CONCURRENCY: '500' })).toEqual({ concurrency: 100 });
	});

	it('gives the pool its limits', () => {
		const pool = new HostPool(poolLimitsFromEnv({ FETCH_CONCURRENCY: '3' }));
		expect(pool.concurrency).toBe(3);
	});
});
