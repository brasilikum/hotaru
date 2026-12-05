// Politeness: a limit on parallel fetches overall and per host, a gap between requests to the
// same host, and a pause for hosts that ask for one (429, 503 with Retry-After).

export interface HostPoolOptions {
	/** Fetches in flight overall. */
	concurrency?: number;
	/** Fetches in flight per host. 531 of the 1,021 feeds are on youtube.com. */
	perHost?: number;
	/** Minimum time between the starts of two requests to the same host. */
	hostSpacingMs?: number;
}

interface HostState {
	active: number;
	lastStart: number;
	pausedUntil: number;
}

interface Waiting {
	host: string;
	start: () => void;
}

/** Longest pause a host can ask for. A day-long Retry-After is the scheduler's business. */
const MAX_PAUSE_MS = 10 * 60_000;

/** Fetches in flight overall the environment asks for: FETCH_CONCURRENCY (1–100, default 12). */
export function poolLimitsFromEnv(env: Record<string, string | undefined> = process.env): {
	concurrency?: number;
} {
	const value = Number(env.FETCH_CONCURRENCY);
	if (!env.FETCH_CONCURRENCY || !Number.isFinite(value)) return {};
	return { concurrency: Math.min(Math.max(Math.round(value), 1), 100) };
}

export class HostPool {
	readonly concurrency: number;
	readonly perHost: number;
	readonly hostSpacingMs: number;
	#active = 0;
	#hosts = new Map<string, HostState>();
	#queue: Waiting[] = [];
	#timer: NodeJS.Timeout | undefined;

	constructor(options: HostPoolOptions = {}) {
		this.concurrency = options.concurrency ?? 12;
		this.perHost = options.perHost ?? 2;
		this.hostSpacingMs = options.hostSpacingMs ?? 250;
	}

	/** Runs `task` when the overall and per-host limits allow it. */
	run<T>(url: string, task: () => Promise<T>): Promise<T> {
		const host = hostKey(url);
		return new Promise<T>((resolve, reject) => {
			this.#queue.push({
				host,
				start: () => {
					task()
						.then(resolve, reject)
						.finally(() => {
							this.#active--;
							this.#state(host).active--;
							this.#drain();
						});
				}
			});
			this.#drain();
		});
	}

	/** Holds back further requests to the host of `url`, e.g. after a 429. */
	pauseHost(url: string, ms: number) {
		const state = this.#state(hostKey(url));
		state.pausedUntil = Math.max(state.pausedUntil, Date.now() + Math.min(ms, MAX_PAUSE_MS));
	}

	/** Until when the host of `url` is paused, if it is. */
	pausedUntil(url: string): Date | undefined {
		const until = this.#hosts.get(hostKey(url))?.pausedUntil ?? 0;
		return until > Date.now() ? new Date(until) : undefined;
	}

	#state(host: string): HostState {
		let state = this.#hosts.get(host);
		if (!state) {
			state = { active: 0, lastStart: 0, pausedUntil: 0 };
			this.#hosts.set(host, state);
		}
		return state;
	}

	#drain() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		const now = Date.now();
		let wakeAt = Infinity;
		for (let i = 0; i < this.#queue.length && this.#active < this.concurrency;) {
			const waiting = this.#queue[i]!;
			const state = this.#state(waiting.host);
			const readyAt = Math.max(state.pausedUntil, state.lastStart + this.hostSpacingMs);
			if (state.active >= this.perHost) {
				i++;
				continue;
			}
			if (readyAt > now) {
				wakeAt = Math.min(wakeAt, readyAt);
				i++;
				continue;
			}
			this.#queue.splice(i, 1);
			this.#active++;
			state.active++;
			state.lastStart = now;
			waiting.start();
		}
		if (wakeAt !== Infinity && this.#queue.length) {
			this.#timer = setTimeout(() => this.#drain(), wakeAt - now);
		}
		// Forget idle hosts, so a long-running process doesn't keep one entry per host forever.
		if (!this.#queue.length && !this.#active) {
			for (const [host, state] of this.#hosts) {
				if (state.pausedUntil <= now) this.#hosts.delete(host);
			}
		}
	}
}

/** Requests to www.example.com and example.com hit the same server. */
function hostKey(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return url;
	}
}
