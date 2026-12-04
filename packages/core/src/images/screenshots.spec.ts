import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { items, subscriptions, userItems } from '../db/schema.ts';
import { unrestrictedDispatcher } from '../feeds/http.ts';
import { testServer } from '../feeds/test-server.ts';
import { addItems, itemImage, stream, type NewItem } from '../services/items.ts';
import { subscribe } from '../services/sources.ts';
import { createUser, testDb } from '../services/test-db.ts';
import { cachedScreenshot } from './cache.ts';
import {
	BROWSER_ARGS,
	ChromiumShooter,
	forgetScreenshot,
	isBlank,
	isConsentHost,
	isConsentPage,
	processTreeMemory,
	SCREENSHOT_MAX_ATTEMPTS,
	SCREENSHOT_RETRY_AFTER_MS,
	SCREENSHOT_WAIT_FOR_EXTRACT_MS,
	screenshotCandidates,
	ScreenshotError,
	ScreenshotQueue,
	screenshotSettings,
	type Shooter
} from './screenshots.ts';

const NOW = new Date('2026-11-15T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const picture = (color = '#e08a2c') =>
	sharp({ create: { width: 1280, height: 720, channels: 3, background: color } })
		.composite([
			{
				input: {
					create: { width: 400, height: 200, channels: 3, background: '#1d3557' }
				},
				left: 100,
				top: 100
			}
		])
		.png()
		.toBuffer();

let db: Db;
let alice: string;
let source: string;
let dir: string;
let n = 0;

const item = (title: string, extra: Partial<NewItem> = {}): NewItem => ({
	guid: `g${++n}`,
	title,
	url: `https://news.test/${n}`,
	publishedAt: new Date(NOW.getTime() - n * 60_000),
	...extra
});
const idOf = (title: string) =>
	db.select({ id: items.id }).from(items).where(eq(items.title, title)).get()!.id;
/** The extract stage has seen the items: they no longer wait for it. */
const extracted = () => db.update(items).set({ textExtractedAt: NOW }).run();
const candidates = (now = NOW) =>
	screenshotCandidates(db, now, 10).map(
		(c) => db.select().from(items).where(eq(items.id, c.itemId)).get()!.title
	);

beforeEach(async () => {
	({ db } = testDb());
	n = 0;
	alice = createUser(db, 'alice');
	source = subscribe(db, alice, { type: 'rss', url: 'https://news.test/feed' }).source.id;
	dir = await mkdtemp(join(tmpdir(), 'hotaru-screenshots-'));
	return () => rm(dir, { recursive: true, force: true });
});

describe('settings', () => {
	it('are off by default, with limits that fit next to other apps', () => {
		const settings = screenshotSettings({});
		expect(settings.enabled).toBe(false);
		expect(settings.sandbox).toBe(true);
		expect(settings.maxMemoryBytes).toBe(768 * 1024 * 1024);
		expect(settings.cpuPercent).toBe(25);
		expect(settings.timeoutMs).toBe(20_000);
	});

	it('read the environment and keep values in range', () => {
		const settings = screenshotSettings({
			SCREENSHOTS: 'on',
			SCREENSHOT_BROWSER: '/usr/bin/chromium',
			SCREENSHOT_MAX_MEMORY_MB: '400',
			SCREENSHOT_CPU_PERCENT: '500',
			SCREENSHOT_TIMEOUT_MS: 'soon'
		});
		expect(settings).toMatchObject({
			enabled: true,
			executablePath: '/usr/bin/chromium',
			maxMemoryBytes: 400 * 1024 * 1024,
			cpuPercent: 100,
			timeoutMs: 20_000
		});
	});
});

describe('which items get a screenshot', () => {
	it('recent web pages without an image, newest first', () => {
		addItems(db, source, [
			item('Newest'),
			item('Has an image', { imageUrl: 'https://news.test/a.jpg' }),
			item('A video', { videoKind: 'video' }),
			item('No link', { url: null }),
			item('Not the web', { url: 'mailto:someone@news.test' }),
			item('Old', { publishedAt: new Date(NOW.getTime() - 15 * DAY) }),
			item('Older')
		]);
		extracted();
		expect(candidates()).toEqual(['Newest', 'Older']);
	});

	it('wait for the extract stage, which may find the article’s image, for an hour', () => {
		addItems(db, source, [item('Fresh')]);
		// The database stamps arrivals with the real time; pin it to the test's clock, so the
		// item is fresh (published within the last 14 days) on any date the test runs.
		db.update(items).set({ createdAt: NOW }).run();
		expect(candidates()).toEqual([]);
		expect(candidates(new Date(NOW.getTime() + SCREENSHOT_WAIT_FOR_EXTRACT_MS - 1000))).toEqual([]);
		expect(candidates(new Date(NOW.getTime() + SCREENSHOT_WAIT_FOR_EXTRACT_MS + 1000))).toEqual([
			'Fresh'
		]);
	});

	it('only for items someone sees: not filtered by the gate, not muted, source not paused', () => {
		addItems(db, source, [item('Filtered'), item('Muted'), item('Shown')]);
		extracted();
		db.update(userItems)
			.set({ gate: 'filtered' })
			.where(eq(userItems.itemId, idOf('Filtered')))
			.run();
		db.update(userItems)
			.set({ gate: 'passed' })
			.where(eq(userItems.itemId, idOf('Shown')))
			.run();
		// A muted item: its user_items row points at a rule. Any id will do with foreign keys off.
		db.$client.pragma('foreign_keys = off');
		db.update(userItems)
			.set({ mutedBy: 'rule' })
			.where(eq(userItems.itemId, idOf('Muted')))
			.run();
		expect(candidates()).toEqual(['Shown']);
		db.update(subscriptions).set({ paused: true }).run();
		expect(candidates()).toEqual([]);
	});

	it('tries a failed item again after a while, a few times at most', async () => {
		addItems(db, source, [item('Flaky')]);
		extracted();
		const queue = new ScreenshotQueue(db, {
			settings: { ...screenshotSettings({}), minFreeBytes: 0, maxLoadPerCore: 64 },
			cache: { dir },
			shooter: { shoot: () => Promise.reject(new Error('down')), close: async () => {} },
			now: () => NOW
		});
		expect(await queue.step()).toMatchObject({ kind: 'failed', error: 'down' });
		expect(candidates()).toEqual([]);
		const later = new Date(NOW.getTime() + SCREENSHOT_RETRY_AFTER_MS + 1000);
		expect(candidates(later)).toEqual(['Flaky']);
		db.update(items).set({ screenshotAttempts: SCREENSHOT_MAX_ATTEMPTS }).run();
		expect(candidates(later)).toEqual([]);
	});
});

describe('the queue', () => {
	const settings = { ...screenshotSettings({}), minFreeBytes: 0, maxLoadPerCore: 64 };

	it('takes one screenshot per turn, stores it in the cache, and the card shows it', async () => {
		addItems(db, source, [item('First'), item('Second')]);
		extracted();
		const shot: string[] = [];
		const shooter: Shooter = {
			shoot: async (url) => {
				shot.push(url);
				return picture();
			},
			close: async () => {}
		};
		const queue = new ScreenshotQueue(db, { settings, cache: { dir }, shooter, now: () => NOW });

		expect(await queue.step()).toMatchObject({ kind: 'taken', itemId: idOf('First') });
		expect(shot).toEqual(['https://news.test/1']);
		expect(await cachedScreenshot('https://news.test/1', { dir })).toBeTruthy();
		const first = stream(db, alice).find((entry) => entry.title === 'First')!;
		expect(first.screenshot).toBe(true);
		expect(first.imageUrl).toBeNull();
		expect(itemImage(db, alice, idOf('First'))).toEqual({
			kind: 'screenshot',
			pageUrl: 'https://news.test/1'
		});

		expect(await queue.step()).toMatchObject({ kind: 'taken', itemId: idOf('Second') });
		expect(await queue.step()).toEqual({ kind: 'none' });
	});

	it('an item’s own image wins over a screenshot', () => {
		addItems(db, source, [item('Both', { imageUrl: 'https://news.test/a.jpg' })]);
		db.update(items).set({ screenshotAt: NOW }).run();
		expect(itemImage(db, alice, idOf('Both'))).toEqual({
			kind: 'image',
			url: 'https://news.test/a.jpg'
		});
	});

	it('takes a new one when the cleanup deleted the file', async () => {
		addItems(db, source, [item('Pruned')]);
		extracted();
		db.update(items).set({ screenshotAt: NOW }).run();
		expect(candidates()).toEqual([]);
		forgetScreenshot(db, idOf('Pruned'));
		expect(candidates()).toEqual(['Pruned']);
	});

	it('waits when the browser can’t start, without using up the item’s tries', async () => {
		addItems(db, source, [item('Patient')]);
		extracted();
		const queue = new ScreenshotQueue(db, {
			settings,
			cache: { dir },
			shooter: {
				shoot: () => Promise.reject(new ScreenshotError('unavailable', 'No usable sandbox.')),
				close: async () => {}
			},
			now: () => NOW
		});
		const step = await queue.step();
		expect(step).toEqual({ kind: 'unavailable', error: 'No usable sandbox.' });
		expect(queue.pauseAfter(step)).toBe(10 * 60_000);
		expect(candidates()).toEqual(['Patient']);
		expect(db.select().from(items).get()!.screenshotAttempts).toBe(0);
	});

	it('a browser that won’t launch is unavailable, not a failed page', async () => {
		const browser = new ChromiumShooter({
			executablePath: join(dir, 'no-such-chromium'),
			maxMemoryBytes: 1024 * 1024 * 1024,
			timeoutMs: 10_000
		});
		await expect(browser.shoot('https://news.test/')).rejects.toMatchObject({
			reason: 'unavailable'
		});
	});

	it('skips its turn while the machine is short of memory or busy', async () => {
		addItems(db, source, [item('Waiting')]);
		extracted();
		const shooter: Shooter = { shoot: async () => picture(), close: async () => {} };
		const short = new ScreenshotQueue(db, {
			settings: { ...settings, minFreeBytes: 512 },
			cache: { dir },
			shooter,
			machine: () => ({ freeBytes: 100, loadPerCore: 0 })
		});
		expect(await short.step()).toEqual({ kind: 'busy', why: 'little memory free' });
		const busy = new ScreenshotQueue(db, {
			settings: { ...settings, maxLoadPerCore: 0.8 },
			cache: { dir },
			shooter,
			machine: () => ({ freeBytes: Infinity, loadPerCore: 1.5 })
		});
		expect(await busy.step()).toEqual({ kind: 'busy', why: 'the machine is busy' });
		expect(candidates()).toEqual(['Waiting']);
	});

	it('pauses long enough that the browser stays within its CPU share', () => {
		const queue = new ScreenshotQueue(db, {
			settings: { ...settings, cpuPercent: 25 },
			cache: { dir },
			shooter: { shoot: async () => picture(), close: async () => {} }
		});
		expect(queue.pauseAfter({ kind: 'taken', itemId: 'x', ms: 4000 })).toBe(12_000);
		expect(queue.pauseAfter({ kind: 'failed', itemId: 'x', ms: 100 })).toBe(1000);
		expect(queue.pauseAfter({ kind: 'none' })).toBe(60_000);
	});
});

describe('helpers', () => {
	it('knows the consent managers that draw cookie banners', () => {
		expect(isConsentHost('cdn.cookielaw.org')).toBe(true);
		expect(isConsentHost('consent.cookiebot.com')).toBe(true);
		expect(isConsentHost('app.usercentrics.eu')).toBe(true);
		expect(isConsentHost('cookielaw.org.evil.test')).toBe(false);
		expect(isConsentHost('news.test')).toBe(false);
	});

	it('knows a consent page that stands in for the article', () => {
		expect(isConsentPage('https://www.golem.de/sonstiges/zustimmung/auswahl.html?from=x')).toBe(
			true
		);
		expect(isConsentPage('https://consent.yahoo.com/v2/collectConsent?sessionId=1')).toBe(true);
		expect(isConsentPage('https://consent.google.com/m?continue=x')).toBe(true);
		expect(isConsentPage('https://news.test/2026/11/consensus-reached')).toBe(false);
		expect(isConsentPage('https://news.test/article')).toBe(false);
	});

	it('tells a blank page from a picture', async () => {
		const white = await sharp({
			create: { width: 200, height: 200, channels: 3, background: '#ffffff' }
		})
			.png()
			.toBuffer();
		expect(await isBlank(white)).toBe(true);
		expect(await isBlank(await picture())).toBe(false);
	});

	it('measures the memory of a process and its children', async () => {
		expect(await processTreeMemory(process.pid)).toBeGreaterThan(10 * 1024 * 1024);
	});
});

// The real browser: Playwright's Chromium, installed for the e2e tests. Skipped without it.
const chromiumPath = await import('playwright-core')
	.then(({ chromium }) => chromium.executablePath())
	.catch(() => '');
const haveChromium = Boolean(chromiumPath && existsSync(chromiumPath));

describe.skipIf(!haveChromium)('Chromium', () => {
	let server: Awaited<ReturnType<typeof testServer>>;
	let image: Buffer;
	beforeAll(async () => {
		image = await picture('#2a9d8f');
		server = await testServer({
			'/article': (_req, res) =>
				res
					.writeHead(200, { 'content-type': 'text/html' })
					.end(
						`<html><body style="margin:0;background:#f4a261"><h1 style="font:64px sans-serif">An article</h1><img src="/pic.png" width="600"><div id="cookie-banner" style="position:fixed;inset:0;background:#fff">We use cookies</div></body></html>`
					),
			'/pic.png': (_req, res) => res.writeHead(200, { 'content-type': 'image/png' }).end(image),
			'/moved': (_req, res) => res.writeHead(302, { location: '/article' }).end(),
			'/gone': (_req, res) => res.writeHead(410, { 'content-type': 'text/html' }).end('Gone'),
			'/blank': (_req, res) =>
				res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body></body></html>')
		});
	});
	afterAll(() => server.close());

	const shooter = (dispatcher = unrestrictedDispatcher()) =>
		new ChromiumShooter({
			maxMemoryBytes: 2048 * 1024 * 1024,
			timeoutMs: 20_000,
			dispatcher
		});

	it('takes a picture of the page, through redirects, with the cookie banner hidden', async () => {
		const browser = shooter();
		try {
			const png = await browser.shoot(server.url('/moved'));
			const meta = await sharp(png).metadata();
			expect([meta.width, meta.height]).toEqual([1280, 720]);
			expect(await isBlank(png)).toBe(false);
			// The banner covered the page in white; hidden, the page's orange shows.
			const { dominant } = await sharp(png).stats();
			expect(dominant.r).toBeGreaterThan(200);
			expect(dominant.b).toBeLessThan(150);
			expect(server.hits['/pic.png']).toBe(1);
		} finally {
			await browser.close();
		}
	}, 60_000);

	it('fails for error pages and blank pages', async () => {
		const browser = shooter();
		try {
			await expect(browser.shoot(server.url('/gone'))).rejects.toMatchObject({ reason: 'http' });
			await expect(browser.shoot(server.url('/blank'))).rejects.toMatchObject({
				reason: 'blank'
			});
		} finally {
			await browser.close();
		}
	}, 60_000);

	it('never reaches a private address: every request goes through the public-only fetcher', async () => {
		// The default dispatcher, as in production: 127.0.0.1 is refused.
		const browser = new ChromiumShooter({ maxMemoryBytes: 2048 * 1024 * 1024, timeoutMs: 20_000 });
		const before = server.hits['/article'] ?? 0;
		try {
			await expect(browser.shoot(server.url('/article'))).rejects.toBeInstanceOf(ScreenshotError);
			expect(server.hits['/article'] ?? 0).toBe(before);
		} finally {
			await browser.close();
		}
	}, 60_000);

	it('uses a browser server in its own container when given its address', async () => {
		const { chromium } = await import('playwright-core');
		const remote = await chromium.launchServer({ headless: true, args: BROWSER_ARGS });
		const browser = new ChromiumShooter({
			browserUrl: remote.wsEndpoint(),
			maxMemoryBytes: 1024 * 1024,
			timeoutMs: 20_000,
			dispatcher: unrestrictedDispatcher()
		});
		try {
			// No watchdog for a remote browser (its container's limit holds): the tiny limit
			// doesn't apply.
			const png = await browser.shoot(server.url('/article'));
			expect(await isBlank(png)).toBe(false);
		} finally {
			await browser.close();
			await remote.close();
		}
	}, 60_000);

	it('stops the browser when it uses more memory than allowed', async () => {
		const browser = new ChromiumShooter({
			maxMemoryBytes: 1024 * 1024,
			timeoutMs: 20_000,
			dispatcher: unrestrictedDispatcher()
		});
		try {
			await expect(browser.shoot(server.url('/article'))).rejects.toMatchObject({
				reason: 'memory'
			});
		} finally {
			await browser.close();
		}
	}, 60_000);
});
