// robots.txt for the pipeline's page fetches (SI-535). A reader who presses "Load full article"
// asks for one page, like a browser; the pipeline fetches pages on its own, so it asks first.
// Rules for "Hotaru" win over the ones for "*". Longest match wins, Allow on a tie (RFC 9309).
// A robots.txt that is missing (4xx) allows everything; one the server fails to send, nothing.
import type { Dispatcher } from 'undici';
import { FeedFetchError, fetchDocument } from './http.ts';
import type { HostPool } from './pool.ts';

const AGENT = 'hotaru';
const CACHE_MS = 24 * 60 * 60 * 1000;
const MAX_ROBOTS_BYTES = 512 * 1024;

interface Rule {
	allow: boolean;
	path: string;
}

export interface RobotsOptions {
	dispatcher?: Dispatcher;
	pool?: HostPool;
	now?: () => number;
}

/** The rules that apply to Hotaru, from a robots.txt. */
export function parseRobots(body: string): Rule[] {
	const groups: { agents: string[]; rules: Rule[] }[] = [];
	let current: { agents: string[]; rules: Rule[] } | undefined;
	let lastWasAgent = false;
	for (const raw of body.split(/\r?\n/)) {
		const line = raw.replace(/#.*$/, '').trim();
		const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
		if (!match) continue;
		const field = match[1]!.toLowerCase();
		const value = match[2]!.trim();
		if (field === 'user-agent') {
			if (!current || !lastWasAgent) {
				current = { agents: [], rules: [] };
				groups.push(current);
			}
			current.agents.push(value.toLowerCase());
			lastWasAgent = true;
		} else if ((field === 'allow' || field === 'disallow') && current) {
			lastWasAgent = false;
			// An empty Disallow allows everything: no rule.
			if (value) current.rules.push({ allow: field === 'allow', path: value });
		} else lastWasAgent = false;
	}
	const ours = groups.filter((group) => group.agents.some((agent) => agent.includes(AGENT)));
	const chosen = ours.length ? ours : groups.filter((group) => group.agents.includes('*'));
	return chosen.flatMap((group) => group.rules);
}

/** Whether `rules` let Hotaru fetch `pathAndQuery`. */
export function robotsAllow(rules: Rule[], pathAndQuery: string): boolean {
	let best: Rule | undefined;
	for (const rule of rules) {
		if (!matches(rule.path, pathAndQuery)) continue;
		const longer = !best || rule.path.length > best.path.length;
		const tieAllows = best && rule.path.length === best.path.length && rule.allow;
		if (longer || tieAllows) best = rule;
	}
	return best?.allow ?? true;
}

/** `*` matches anything, `$` at the end anchors. */
function matches(pattern: string, path: string): boolean {
	const anchored = pattern.endsWith('$');
	const body = anchored ? pattern.slice(0, -1) : pattern;
	const regex = body
		.split('*')
		.map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
		.join('.*');
	return new RegExp(`^${regex}${anchored ? '$' : ''}`).test(path);
}

interface Entry {
	rules: Rule[];
	/** The robots.txt failed on the server's side, so nothing is allowed for now. */
	unreachable: boolean;
	until: number;
}

const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<Entry>>();
/** A robots.txt that couldn't be read because of the server is asked again after an hour. */
const UNREACHABLE_CACHE_MS = 60 * 60 * 1000;

export type RobotsVerdict = 'allowed' | 'disallowed' | 'unreachable';

/**
 * Whether the site's robots.txt lets Hotaru fetch the page. A site without one (4xx) allows
 * everything. One whose robots.txt fails on the server's side (5xx, or no answer) allows
 * nothing for an hour: `unreachable` (RFC 9309, 2.3.1). Each site's rules are kept for a day.
 */
export async function robotsVerdict(
	url: string,
	options: RobotsOptions = {}
): Promise<RobotsVerdict> {
	const now = options.now?.() ?? Date.now();
	const { origin, pathname, search } = new URL(url);
	let entry = cache.get(origin);
	if (!entry || entry.until < now) {
		// Units of one batch often share a site: one fetch for all of them.
		let lookup = pending.get(origin);
		if (!lookup) {
			lookup = loadRules(origin, options, now).finally(() => pending.delete(origin));
			pending.set(origin, lookup);
		}
		entry = await lookup;
	}
	if (entry.unreachable) return 'unreachable';
	return robotsAllow(entry.rules, pathname + search) ? 'allowed' : 'disallowed';
}

async function loadRules(origin: string, options: RobotsOptions, now: number): Promise<Entry> {
	let entry: Entry;
	try {
		const robotsUrl = `${origin}/robots.txt`;
		const request = () =>
			fetchDocument(robotsUrl, {
				dispatcher: options.dispatcher,
				maxBytes: MAX_ROBOTS_BYTES,
				headers: { accept: 'text/plain,*/*;q=0.1' }
			});
		const page = await (options.pool ? options.pool.run(robotsUrl, request) : request());
		// An HTML page is a site answering every path with its own page: no robots.txt.
		const rules =
			page.status === 'ok' && !/html/i.test(page.contentType) ? parseRobots(page.body) : [];
		entry = { rules, unreachable: false, until: now + CACHE_MS };
	} catch (error) {
		const status = error instanceof FeedFetchError ? error.httpStatus : undefined;
		// A private address: the page fetch is refused too, and says so better.
		if (error instanceof FeedFetchError && error.kind === 'blocked')
			return { rules: [], unreachable: false, until: now };
		entry =
			status !== undefined && status >= 400 && status < 500
				? { rules: [], unreachable: false, until: now + CACHE_MS }
				: { rules: [], unreachable: true, until: now + UNREACHABLE_CACHE_MS };
	}
	cache.set(origin, entry);
	return entry;
}

/** For tests. */
export function clearRobotsCache() {
	cache.clear();
}
