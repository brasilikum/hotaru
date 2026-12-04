// Screenshots for items without an image (SI-543): the fourth and last choice for a card's image,
// after the feed's media, the content's first image and the page's share image (docs/images.md).
// A headless Chromium takes them one page at a time, in a queue that stays inside the CPU and
// memory it is given: the VPS runs other apps too.
//
// Every request the browser makes goes through Hotaru's own fetcher, which refuses private and
// loopback addresses at every connection, so a page can't make the browser read internal services
// (the same rule as for feeds, feeds/http.ts). Whatever isn't intercepted goes to a proxy that
// doesn't exist, and WebRTC can't use UDP.
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { availableParallelism, freemem, loadavg } from 'node:os';
import { promisify } from 'node:util';
import { and, desc, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Browser, BrowserServer, Page, Route } from 'playwright-core';
import sharp from 'sharp';
import { fetch, type Dispatcher } from 'undici';
import type { Db } from '../db/client.ts';
import { items, subscriptions, userItems } from '../db/schema.ts';
import { isPrivateAddress, publicDispatcher } from '../feeds/http.ts';
import { storeScreenshot, type ImageCacheSettings } from './cache.ts';

/** Only items this new get a screenshot, as for share images: older ones are history. */
export const SCREENSHOT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** An item is tried this many times at most. */
export const SCREENSHOT_MAX_ATTEMPTS = 2;
/** A failed item waits this long before its next try. */
export const SCREENSHOT_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
/**
 * Items the extract stage hasn't seen yet wait for it (it may find the article's image), but not
 * longer than this: without the pipeline it never comes.
 */
export const SCREENSHOT_WAIT_FOR_EXTRACT_MS = 60 * 60 * 1000;

/** The browser window: a 16:9 page, scaled to the cache's 1200 px like every image. */
const VIEWPORT = { width: 1280, height: 720 };
/** One response the browser gets is at most this large. */
const MAX_RESOURCE_BYTES = 8 * 1024 * 1024;
/** The browser is started again after this many pages, so leaks don't add up. */
const RECYCLE_AFTER = 40;
/** How often the browser's memory is checked while it works. */
const WATCHDOG_MS = 250;
/** A browser with nothing to do for this long is closed, to give its memory back. */
const CLOSE_IDLE_AFTER_MS = 2 * 60 * 1000;
/** No new item, or the machine is busy: look again after this long. */
const IDLE_MS = 60_000;
/** The browser didn't start: try again after this long, without trying every item. */
const UNAVAILABLE_MS = 10 * 60_000;

export interface ScreenshotSettings {
	/** SCREENSHOTS=on. Off by default: development and tests have no browser to spare. */
	enabled: boolean;
	/** SCREENSHOT_BROWSER: the Chromium to run. Default: the one Playwright installed. */
	executablePath?: string;
	/**
	 * SCREENSHOT_BROWSER_URL: a Playwright browser server in its own container (ws://…), instead
	 * of a Chromium started here. Its container's limits then bound its CPU and memory.
	 */
	browserUrl?: string;
	/**
	 * SCREENSHOT_SANDBOX: Chromium's sandbox, on unless set to `off`. Without it, a page that
	 * breaks out of the renderer runs as the app's user, next to the databases.
	 */
	sandbox: boolean;
	/** SCREENSHOT_MAX_MEMORY_MB: the browser's memory, all its processes. Default 768. */
	maxMemoryBytes: number;
	/**
	 * SCREENSHOT_CPU_PERCENT: the share of one core the queue uses on average, 1–100. Default 25:
	 * after a page that took 4 s it waits 12 s.
	 */
	cpuPercent: number;
	/** SCREENSHOT_TIMEOUT_MS: the most one page may take, from start to picture. Default 20 s. */
	timeoutMs: number;
	/** SCREENSHOT_MIN_FREE_MB: no screenshot while the machine has less memory free. Default 512. */
	minFreeBytes: number;
	/**
	 * SCREENSHOT_MAX_LOAD: no screenshot while the load average per core is above this.
	 * Default 0.8.
	 */
	maxLoadPerCore: number;
}

const numberFrom = (value: string | undefined, fallback: number, min: number, max: number) => {
	const n = Number(value);
	return value?.trim() && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** The settings from the environment (docs/images.md). */
export function screenshotSettings(env: NodeJS.ProcessEnv = process.env): ScreenshotSettings {
	const mb = 1024 * 1024;
	return {
		enabled: /^(on|true|1|yes)$/i.test(env.SCREENSHOTS?.trim() ?? ''),
		executablePath: env.SCREENSHOT_BROWSER?.trim() || undefined,
		browserUrl: env.SCREENSHOT_BROWSER_URL?.trim() || undefined,
		sandbox: !/^(off|false|0|no)$/i.test(env.SCREENSHOT_SANDBOX?.trim() ?? ''),
		maxMemoryBytes: numberFrom(env.SCREENSHOT_MAX_MEMORY_MB, 768, 128, 16384) * mb,
		cpuPercent: numberFrom(env.SCREENSHOT_CPU_PERCENT, 25, 1, 100),
		timeoutMs: numberFrom(env.SCREENSHOT_TIMEOUT_MS, 20_000, 3_000, 120_000),
		minFreeBytes: numberFrom(env.SCREENSHOT_MIN_FREE_MB, 512, 0, 65536) * mb,
		maxLoadPerCore: numberFrom(env.SCREENSHOT_MAX_LOAD, 0.8, 0.05, 64)
	};
}

export interface ScreenshotCandidate {
	itemId: string;
	url: string;
}

/**
 * Items that need a screenshot, newest first: no image of their own and no screenshot yet, a web
 * page to take it of (not a video), published in the last 14 days, seen by the extract stage (or
 * waiting for it for an hour), not failed too often, and in the stream of someone who follows the
 * source: not filtered by the gate, not muted.
 */
export function screenshotCandidates(db: Db, now: Date, limit = 1): ScreenshotCandidate[] {
	const t = now.getTime();
	const visible = sql`exists (select 1 from ${userItems}
		inner join ${subscriptions} on ${subscriptions.userId} = ${userItems.userId}
			and ${subscriptions.sourceId} = ${items.sourceId}
		where ${userItems.itemId} = ${items.id}
			and ${subscriptions.paused} = 0
			and (${userItems.gate} is null or ${userItems.gate} = 'passed')
			and ${userItems.mutedBy} is null)`;
	return db
		.select({ itemId: items.id, url: sql<string>`${items.url}` })
		.from(items)
		.where(
			and(
				isNull(items.imageUrl),
				isNull(items.screenshotAt),
				isNotNull(items.url),
				or(sql`${items.url} like 'https://%'`, sql`${items.url} like 'http://%'`),
				isNull(items.videoKind),
				gt(items.publishedAt, new Date(t - SCREENSHOT_MAX_AGE_MS)),
				or(
					eq(items.screenshotAttempts, 0),
					and(
						lt(items.screenshotAttempts, SCREENSHOT_MAX_ATTEMPTS),
						lt(items.screenshotFailedAt, new Date(t - SCREENSHOT_RETRY_AFTER_MS))
					)
				),
				or(
					isNotNull(items.textExtractedAt),
					lt(items.createdAt, new Date(t - SCREENSHOT_WAIT_FOR_EXTRACT_MS))
				),
				visible
			)
		)
		.orderBy(desc(items.publishedAt))
		.limit(limit)
		.all();
}

/** Records a screenshot in the cache: the card shows it from now on. */
export function markScreenshotTaken(db: Db, itemId: string, now: Date) {
	db.update(items)
		.set({ screenshotAt: now, screenshotFailedAt: null })
		.where(eq(items.id, itemId))
		.run();
}

/** Records a failed attempt. After SCREENSHOT_MAX_ATTEMPTS the item goes without. */
export function markScreenshotFailed(db: Db, itemId: string, now: Date) {
	db.update(items)
		.set({
			screenshotAttempts: sql`${items.screenshotAttempts} + 1`,
			screenshotFailedAt: now
		})
		.where(eq(items.id, itemId))
		.run();
}

/**
 * The cleanup deleted an item's screenshot: forget it, so the queue takes a new one while the
 * item is recent enough.
 */
export function forgetScreenshot(db: Db, itemId: string) {
	db.update(items).set({ screenshotAt: null }).where(eq(items.id, itemId)).run();
}

// --- The browser -----------------------------------------------------------------------------

/** Takes a picture of a web page: PNG bytes of the visible part. */
export interface Shooter {
	shoot(url: string): Promise<Uint8Array>;
	/** Stops the browser, if one runs. */
	close(): Promise<void>;
}

export class ScreenshotError extends Error {
	/** `unavailable`: the browser didn't start or can't be reached; not the page's fault. */
	readonly reason:
		'blocked' | 'http' | 'blank' | 'wall' | 'memory' | 'timeout' | 'browser' | 'unavailable';
	constructor(reason: ScreenshotError['reason'], message: string) {
		super(message);
		this.name = 'ScreenshotError';
		this.reason = reason;
	}
}

/**
 * Consent managers whose scripts draw the cookie banners. Blocked outright: without the script
 * there is no banner, and the page underneath usually shows.
 */
const CONSENT_HOSTS = [
	'cookielaw.org',
	'onetrust.com',
	'cookiebot.com',
	'usercentrics.eu',
	'usercentrics.com',
	'privacy-center.org',
	'consensu.org',
	'quantcast.com',
	'sp-prod.net',
	'privacy-mgmt.com',
	'trustarc.com',
	'osano.com',
	'iubenda.com',
	'cookieinformation.com',
	'cookie-script.com',
	'consentmanager.net',
	'cookiefirst.com',
	'termly.io',
	'cookieyes.com',
	'didomi.io',
	'fundingchoicesmessages.google.com'
];

export const isConsentHost = (hostname: string) => {
	const host = hostname.toLowerCase();
	return CONSENT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
};

/** Banners drawn without a known manager's script: hidden by their usual names. */
const CONSENT_CSS = `
#onetrust-consent-sdk, #CybotCookiebotDialog, #usercentrics-root, #didomi-host, #cmpbox,
#cmpwrapper, .qc-cmp2-container, [id^="sp_message_container"], .fc-consent-root, .cc-window,
#cookie-banner, .cookie-banner, #cookie-notice, .cookie-notice, #cookie-law-info-bar,
[id*="cookie-consent" i], [class*="cookie-consent" i], [id*="cookiebanner" i],
[class*="cookiebanner" i], [aria-label*="cookie" i][role="dialog"],
[aria-label*="consent" i][role="dialog"] { display: none !important; }
html, body { overflow: auto !important; position: static !important; }
`;

/** Buttons that accept a banner, in the languages most feeds are in. */
const ACCEPT_BUTTON =
	'^(accept|accept all|accept cookies|allow all|agree|i agree|ok|okay|got it|alle akzeptieren|akzeptieren|alle zulassen|zustimmen|einverstanden|tout accepter|accepter|j.accepte|aceptar|aceptar todo|accetta|accetta tutto|alles accepteren|すべて同意|同意する)$';

/**
 * A page that sent the browser to a consent page instead of the article: a picture of that says
 * nothing about the item.
 */
export function isConsentPage(url: string): boolean {
	try {
		const { hostname, pathname } = new URL(url);
		return (
			/^(consent|cmp|privacy|gdpr)\./i.test(hostname) ||
			/(consent|zustimmung|einwilligung|cookie-?wall|gdpr)/i.test(pathname)
		);
	} catch {
		return false;
	}
}

/** A fixed layer covering more of the window than this is a wall in front of the page. */
const WALL_SHARE = 0.3;
/** A fixed bar along the bottom edge covering more than this is a banner. */
const BAR_SHARE = 0.08;

/** Hides what's left of a cookie banner: the usual names, then a click on its accept button. */
async function dismissConsent(page: Page) {
	await page.addStyleTag({ content: CONSENT_CSS }).catch(() => undefined);
	// Runs in the page; a string, since core has no DOM types.
	const click = `(() => {
		const accept = new RegExp(${JSON.stringify(ACCEPT_BUTTON)}, 'i');
		const buttons = document.querySelectorAll(
			'button, [role="button"], a[href="#"], input[type="button"], input[type="submit"]'
		);
		for (const button of buttons) {
			const text = (button.innerText || button.value || '').trim();
			if (text.length > 30 || !accept.test(text)) continue;
			const box = button.getBoundingClientRect();
			if (!box.width || !box.height) continue;
			button.click();
			return;
		}
	})()`;
	await page.evaluate(click).catch(() => undefined);
	await page.waitForTimeout(300);
	// A wall of the site's own making: a fixed layer over much of the window, or a modal
	// dialog. Headers and bars are smaller, so they stay.
	const unwall = `(() => {
		const area = innerWidth * innerHeight;
		for (const element of document.querySelectorAll('body *')) {
			const style = getComputedStyle(element);
			const modal = element.getAttribute('aria-modal') === 'true';
			if (!modal && style.position !== 'fixed' && style.position !== 'sticky') continue;
			const box = element.getBoundingClientRect();
			const visible = Math.max(0, Math.min(box.right, innerWidth) - Math.max(box.left, 0)) *
				Math.max(0, Math.min(box.bottom, innerHeight) - Math.max(box.top, 0));
			// A bar along the bottom edge is a banner (cookies, offers, apps), smaller or not.
			const bottomBar = box.bottom >= innerHeight - 2 && visible > area * ${BAR_SHARE};
			if (modal || bottomBar || visible > area * ${WALL_SHARE}) element.remove();
		}
		for (const root of [document.documentElement, document.body]) {
			root.style.setProperty('overflow', 'auto', 'important');
			root.style.setProperty('filter', 'none', 'important');
		}
	})()`;
	await page.evaluate(unwall).catch(() => undefined);
}

/** A screenshot of one color: a page that didn't render, or a wall in front of it. */
export async function isBlank(png: Uint8Array): Promise<boolean> {
	const { channels } = await sharp(png).stats();
	return channels.slice(0, 3).every((c) => c.stdev < 4);
}

const execFileAsync = promisify(execFile);

/**
 * Resident memory of a process and everything it started, in bytes: the browser's processes
 * (renderer, GPU, network). /proc on Linux, ps elsewhere. 0 when it can't be read.
 */
export async function processTreeMemory(rootPid: number): Promise<number> {
	const rows: Array<{ pid: number; ppid: number; rss: number }> = [];
	if (process.platform === 'linux') {
		const page = 4096;
		for (const name of await readdir('/proc').catch(() => [] as string[])) {
			if (!/^\d+$/.test(name)) continue;
			const stat = await readFile(`/proc/${name}/stat`, 'utf8').catch(() => '');
			// After the command name in parentheses: state, ppid, … rss is the 22nd field.
			const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
			if (fields.length < 22) continue;
			rows.push({ pid: Number(name), ppid: Number(fields[1]), rss: Number(fields[21]) * page });
		}
	} else {
		const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid=,rss=']).catch(() => ({
			stdout: ''
		}));
		for (const line of stdout.split('\n')) {
			const [pid, ppid, rss] = line.trim().split(/\s+/).map(Number);
			if (pid && ppid !== undefined && rss !== undefined) rows.push({ pid, ppid, rss: rss * 1024 });
		}
	}
	const children = new Map<number, number[]>();
	for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row.pid]);
	const rss = new Map(rows.map((row) => [row.pid, row.rss]));
	let total = 0;
	const queue = [rootPid];
	const seen = new Set<number>();
	while (queue.length) {
		const pid = queue.pop()!;
		if (seen.has(pid)) continue;
		seen.add(pid);
		total += rss.get(pid) ?? 0;
		queue.push(...(children.get(pid) ?? []));
	}
	return total;
}

/** Response headers the browser must not get from the fetcher: it decoded and measured the body. */
const DROPPED_RESPONSE_HEADERS = new Set([
	'content-encoding',
	'content-length',
	'transfer-encoding',
	'connection',
	'keep-alive'
]);
/** Request headers the fetcher sets itself. */
const DROPPED_REQUEST_HEADERS = new Set([
	'host',
	'connection',
	'content-length',
	'accept-encoding',
	'keep-alive',
	'transfer-encoding',
	'upgrade'
]);
/** What a picture of the page doesn't need. */
const BLOCKED_TYPES = new Set(['media', 'websocket', 'eventsource', 'manifest', 'texttrack']);

async function readCapped(body: AsyncIterable<Uint8Array> | null, max: number): Promise<Buffer> {
	if (!body) return Buffer.alloc(0);
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body) {
		size += chunk.byteLength;
		if (size > max) throw new Error('Too large');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

/**
 * Chromium's switches: one renderer, a small JavaScript heap, nothing in the background, and no
 * WebRTC over UDP (which no proxy sees). The browser container uses the same (docs/images.md).
 */
export const BROWSER_ARGS = [
	'--disable-dev-shm-usage',
	'--disable-gpu',
	'--disable-extensions',
	'--disable-background-networking',
	'--disable-component-update',
	'--disable-sync',
	'--disable-features=Translate,MediaRouter,OptimizationHints,NetworkPrediction',
	'--dns-prefetch-disable',
	'--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
	'--webrtc-ip-handling-policy=disable_non_proxied_udp',
	'--renderer-process-limit=1',
	'--js-flags=--max-old-space-size=256',
	'--mute-audio',
	'--no-first-run',
	'--hide-scrollbars'
];

/** Anything the interception doesn't answer goes here, where nothing listens. */
const DEAD_PROXY = { server: 'http://127.0.0.1:9' };

/** Redirects followed for one request; each hop is checked again. */
const MAX_REDIRECTS = 5;

class BlockedRequest extends Error {}

/**
 * Fetches for the browser, following redirects itself: the dispatcher checks every hostname's
 * addresses as it connects, and an IP literal, which skips that lookup, is checked here, at
 * every hop. Returns the response and the URL it came from.
 */
async function fetchPublic(
	url: URL,
	init: { method: string; headers: Record<string, string>; body?: Buffer },
	dispatcher: Dispatcher | undefined,
	timeoutMs: number,
	checkLiterals: boolean
) {
	let current = url;
	let { method, body } = init;
	for (let hop = 0; ; hop++) {
		if (!/^https?:$/.test(current.protocol)) throw new BlockedRequest('Not http(s)');
		const host = current.hostname.replace(/^\[|\]$/g, '');
		if (checkLiterals && isIP(host) && isPrivateAddress(host))
			throw new BlockedRequest(`${host} is a private address`);
		const response = await fetch(current, {
			method,
			headers: init.headers,
			body,
			redirect: 'manual',
			dispatcher: dispatcher ?? publicDispatcher(),
			signal: AbortSignal.timeout(timeoutMs)
		});
		const location = response.headers.get('location');
		if (response.status < 300 || response.status > 399 || !location || hop >= MAX_REDIRECTS)
			return { response, url: current };
		await response.body?.cancel().catch(() => undefined);
		current = new URL(location, current);
		if (
			response.status === 303 ||
			((response.status === 301 || response.status === 302) && method === 'POST')
		) {
			method = 'GET';
			body = undefined;
		}
	}
}

export interface ChromiumShooterOptions {
	executablePath?: string;
	/** A Playwright browser server to connect to, instead of starting Chromium. */
	browserUrl?: string;
	/** Chromium's sandbox. Default on. */
	sandbox?: boolean;
	maxMemoryBytes: number;
	timeoutMs: number;
	/** The fetcher's dispatcher. Default: the one that refuses private addresses. Tests: any. */
	dispatcher?: Dispatcher;
	log?: (message: string) => void;
}

/** Takes screenshots with a headless Chromium through Playwright. One page at a time. */
export class ChromiumShooter implements Shooter {
	readonly #options: ChromiumShooterOptions;
	#server: BrowserServer | undefined;
	#browser: Browser | undefined;
	#shots = 0;
	#busy = false;

	constructor(options: ChromiumShooterOptions) {
		this.#options = options;
	}

	async #launch(): Promise<Browser> {
		if (this.#browser?.isConnected()) return this.#browser;
		await this.close();
		try {
			return await this.#start();
		} catch (error) {
			await this.close();
			throw new ScreenshotError(
				'unavailable',
				`The browser didn’t start: ${(error as Error)?.message?.split('\n')[0] ?? error}`
			);
		}
	}

	async #start(): Promise<Browser> {
		const { chromium } = await import('playwright-core');
		if (this.#options.browserUrl) {
			// A browser server in its own container: no access to the data volume, and its
			// container's limits bound it.
			this.#browser = await chromium.connect(this.#options.browserUrl, { timeout: 30_000 });
			this.#shots = 0;
			return this.#browser;
		}
		this.#server = await chromium.launchServer({
			executablePath: this.#options.executablePath,
			headless: true,
			// Pages are anyone's: a renderer exploit must stay in the sandbox.
			chromiumSandbox: this.#options.sandbox ?? true,
			timeout: 30_000,
			// Anything not answered by the interception below goes nowhere.
			proxy: DEAD_PROXY,
			args: BROWSER_ARGS
		});
		this.#browser = await chromium.connect(this.#server.wsEndpoint());
		this.#shots = 0;
		return this.#browser;
	}

	/** Stops the browser at once: its memory went over the limit, or a page hung. */
	async #kill() {
		const server = this.#server;
		const browser = this.#browser;
		this.#server = undefined;
		this.#browser = undefined;
		if (server) await server.kill().catch(() => undefined);
		// A remote browser: dropping the connection closes its pages.
		else await browser?.close().catch(() => undefined);
	}

	async close(): Promise<void> {
		const browser = this.#browser;
		const server = this.#server;
		this.#browser = undefined;
		this.#server = undefined;
		await browser?.close().catch(() => undefined);
		await server?.close().catch(() => undefined);
	}

	/** Answers one of the browser's requests through Hotaru's fetcher, or refuses it. */
	async #answer(route: Route) {
		const request = route.request();
		let url: URL;
		try {
			url = new URL(request.url());
		} catch {
			return route.abort('blockedbyclient').catch(() => undefined);
		}
		if (
			!/^https?:$/.test(url.protocol) ||
			BLOCKED_TYPES.has(request.resourceType()) ||
			isConsentHost(url.hostname)
		) {
			return route.abort('blockedbyclient').catch(() => undefined);
		}
		try {
			const headers: Record<string, string> = {};
			for (const [name, value] of Object.entries(await request.allHeaders())) {
				if (!name.startsWith(':') && !DROPPED_REQUEST_HEADERS.has(name)) headers[name] = value;
			}
			const { response } = await fetchPublic(
				url,
				{ method: request.method(), headers, body: request.postDataBuffer() ?? undefined },
				this.#options.dispatcher,
				Math.min(15_000, this.#options.timeoutMs),
				!this.#options.dispatcher
			);
			const body = await readCapped(response.body, MAX_RESOURCE_BYTES);
			const answer: Record<string, string> = {};
			response.headers.forEach((value, name) => {
				if (!DROPPED_RESPONSE_HEADERS.has(name) && name !== 'set-cookie') answer[name] = value;
			});
			const cookies = response.headers.getSetCookie();
			if (cookies.length) answer['set-cookie'] = cookies.join('\n');
			await route.fulfill({ status: response.status, headers: answer, body });
		} catch {
			// A private address, a timeout, too large: the page goes without it.
			await route.abort('failed').catch(() => undefined);
		}
	}

	/** Where a page's redirects end, checked hop by hop like every request. */
	async #finalUrl(url: string): Promise<string> {
		try {
			const { response, url: final } = await fetchPublic(
				new URL(url),
				{ method: 'GET', headers: { accept: 'text/html,*/*;q=0.8' } },
				this.#options.dispatcher,
				Math.min(15_000, this.#options.timeoutMs),
				!this.#options.dispatcher
			);
			await response.body?.cancel().catch(() => undefined);
			return final.href;
		} catch (error) {
			if (error instanceof BlockedRequest) throw new ScreenshotError('blocked', error.message);
			throw new ScreenshotError('http', (error as Error)?.message ?? 'The page didn’t load.');
		}
	}

	async shoot(url: string): Promise<Uint8Array> {
		if (this.#busy) throw new ScreenshotError('browser', 'One page at a time.');
		if (!/^https?:\/\//i.test(url)) throw new ScreenshotError('blocked', 'Not a web page.');
		this.#busy = true;
		const { maxMemoryBytes, timeoutMs } = this.#options;
		let stopped: ScreenshotError | undefined;
		let watchdog: NodeJS.Timeout | undefined;
		let deadline: NodeJS.Timeout | undefined;
		try {
			const browser = await this.#launch();
			const pid = this.#server?.process().pid;
			const stop = (error: ScreenshotError) => {
				stopped ??= error;
				void this.#kill();
			};
			deadline = setTimeout(
				() => stop(new ScreenshotError('timeout', `The page took longer than ${timeoutMs} ms.`)),
				timeoutMs
			);
			if (pid) {
				watchdog = setInterval(() => {
					void processTreeMemory(pid).then((bytes) => {
						if (bytes > maxMemoryBytes)
							stop(
								new ScreenshotError(
									'memory',
									`The browser used ${Math.round(bytes / 1048576)} MB, more than ${Math.round(maxMemoryBytes / 1048576)} MB.`
								)
							);
					});
				}, WATCHDOG_MS);
			}

			const context = await browser.newContext({
				viewport: VIEWPORT,
				deviceScaleFactor: 1,
				serviceWorkers: 'block',
				acceptDownloads: false,
				locale: 'en-US',
				reducedMotion: 'reduce',
				// Also per page, for a browser server started without it.
				proxy: DEAD_PROXY
			});
			try {
				await context.route('**/*', (route) => this.#answer(route));
				await context.routeWebSocket('**', (socket) => socket.close());
				const page = await context.newPage();
				// The browser doesn't follow a redirect the interception answers, so find where the
				// page ends up first: relative links then resolve against the right address.
				const target = await this.#finalUrl(url);
				const response = await page.goto(target, {
					waitUntil: 'domcontentloaded',
					timeout: timeoutMs
				});
				if (!response) throw new ScreenshotError('http', 'The page didn’t load.');
				if (response.status() >= 400)
					throw new ScreenshotError('http', `The page answered ${response.status()}.`);
				await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => undefined);
				if (isConsentPage(page.url()))
					throw new ScreenshotError('wall', 'The page is a consent wall.');
				await dismissConsent(page);
				await page.waitForTimeout(600);
				const png = await page.screenshot({ type: 'png', timeout: 5_000, animations: 'disabled' });
				if (await isBlank(png)) throw new ScreenshotError('blank', 'The page is blank.');
				return png;
			} finally {
				await context.close().catch(() => undefined);
			}
		} catch (error) {
			if (stopped) throw stopped;
			if (error instanceof ScreenshotError) throw error;
			throw new ScreenshotError('browser', (error as Error)?.message?.split('\n')[0] ?? 'Failed');
		} finally {
			clearTimeout(deadline);
			clearInterval(watchdog);
			this.#busy = false;
			if (++this.#shots >= RECYCLE_AFTER) await this.close();
		}
	}
}

// --- The queue -------------------------------------------------------------------------------

export interface ScreenshotQueueOptions {
	settings: ScreenshotSettings;
	cache: Pick<ImageCacheSettings, 'dir'>;
	/** Default: a ChromiumShooter with the settings. Tests pass a fake. */
	shooter?: Shooter;
	now?: () => Date;
	/** Free memory and load average per core; the machine's by default. */
	machine?: () => { freeBytes: number; loadPerCore: number };
	log?: (message: string) => void;
}

export type ScreenshotStep =
	| { kind: 'none' }
	| { kind: 'busy'; why: string }
	| { kind: 'unavailable'; error: string }
	| { kind: 'taken' | 'failed'; itemId: string; ms: number; error?: string };

const machineNow = () => ({
	freeBytes: freemem(),
	loadPerCore: (loadavg()[0] ?? 0) / Math.max(1, availableParallelism())
});

/**
 * Takes the screenshots, one at a time: the newest item that needs one, then a pause long enough
 * that the browser's CPU time stays within its share. Skips its turn while the machine is short
 * of memory or busy. Runs in the app process, next to the scheduler.
 */
export class ScreenshotQueue {
	readonly #db: Db;
	readonly #options: ScreenshotQueueOptions;
	readonly #shooter: Shooter;
	readonly #now: () => Date;
	readonly #log: (message: string) => void;
	#timer: NodeJS.Timeout | undefined;
	#running = false;
	#stopped = true;
	#idleSince = 0;

	constructor(db: Db, options: ScreenshotQueueOptions) {
		this.#db = db;
		this.#options = options;
		this.#now = options.now ?? (() => new Date());
		this.#log = options.log ?? ((message) => console.info(`[screenshots] ${message}`));
		this.#shooter =
			options.shooter ??
			new ChromiumShooter({
				executablePath: options.settings.executablePath,
				browserUrl: options.settings.browserUrl,
				sandbox: options.settings.sandbox,
				maxMemoryBytes: options.settings.maxMemoryBytes,
				timeoutMs: options.settings.timeoutMs,
				log: this.#log
			});
	}

	/** One turn: one screenshot at most. Never rejects. */
	async step(): Promise<ScreenshotStep> {
		const { settings } = this.#options;
		const machine = (this.#options.machine ?? machineNow)();
		if (machine.freeBytes < settings.minFreeBytes)
			return { kind: 'busy', why: 'little memory free' };
		if (machine.loadPerCore > settings.maxLoadPerCore)
			return { kind: 'busy', why: 'the machine is busy' };

		const now = this.#now();
		const [candidate] = screenshotCandidates(this.#db, now, 1);
		if (!candidate) return { kind: 'none' };
		const started = Date.now();
		try {
			const png = await this.#shooter.shoot(candidate.url);
			await storeScreenshot(candidate.url, png, this.#options.cache);
			markScreenshotTaken(this.#db, candidate.itemId, this.#now());
			return { kind: 'taken', itemId: candidate.itemId, ms: Date.now() - started };
		} catch (error) {
			// No browser: not the item's fault, so it keeps its tries.
			if (error instanceof ScreenshotError && error.reason === 'unavailable')
				return { kind: 'unavailable', error: error.message };
			markScreenshotFailed(this.#db, candidate.itemId, this.#now());
			const message = (error as Error)?.message ?? String(error);
			return { kind: 'failed', itemId: candidate.itemId, ms: Date.now() - started, error: message };
		}
	}

	/** How long to wait after a turn: the CPU share's pause after work, a minute without. */
	pauseAfter(step: ScreenshotStep): number {
		if (step.kind === 'unavailable') return UNAVAILABLE_MS;
		if (step.kind === 'none' || step.kind === 'busy') return IDLE_MS;
		const share = this.#options.settings.cpuPercent / 100;
		return Math.max(1_000, Math.round(step.ms * (1 / share - 1)));
	}

	start() {
		if (!this.#stopped) return;
		this.#stopped = false;
		this.#schedule(0);
	}

	#schedule(ms: number) {
		if (this.#stopped) return;
		this.#timer = setTimeout(() => void this.#turn(), ms);
		this.#timer.unref();
	}

	async #turn() {
		if (this.#running || this.#stopped) return;
		this.#running = true;
		let step: ScreenshotStep = { kind: 'none' };
		try {
			step = await this.step();
			if (step.kind === 'failed') this.#log(`no screenshot of ${step.itemId}: ${step.error}`);
			if (step.kind === 'unavailable')
				this.#log(`${step.error} Trying again in ${UNAVAILABLE_MS / 60_000} minutes.`);
			if (step.kind === 'none' || step.kind === 'busy' || step.kind === 'unavailable') {
				this.#idleSince ||= Date.now();
				if (Date.now() - this.#idleSince >= CLOSE_IDLE_AFTER_MS) await this.#shooter.close();
			} else {
				this.#idleSince = 0;
			}
		} catch (error) {
			this.#log(`screenshot turn failed: ${String(error)}`);
		} finally {
			this.#running = false;
			this.#schedule(this.pauseAfter(step));
		}
	}

	/** Stops the queue and the browser. A screenshot being taken is dropped. */
	async stop(): Promise<void> {
		this.#stopped = true;
		clearTimeout(this.#timer);
		await this.#shooter.close();
	}
}
