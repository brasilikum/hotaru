// The polling loop: every minute, fetch the sources that are due. Runs in the app process
// (ADR-0001), as a plain loop rather than durable tasks (ADR-0004).
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { polledSourceTypes } from '../feeds/source-types.ts';
import type { Db } from '../db/client.ts';
import { sources, subscriptions } from '../db/schema.ts';
import { refreshSource, type RefreshOptions, type RefreshResult } from '../feeds/refresh.ts';
import { pruneImageCache, type ImageCacheSettings } from '../images/cache.ts';
import { expireFilterRules } from '../services/filters.ts';
import { retryForwards, type ForwardOptions } from '../services/forwarding.ts';
import { retryRaindropSaves, type RaindropOptions } from '../services/raindrop.ts';
import { pruneItemContent } from '../services/retention.ts';
import { runDueTasteReviews } from '../services/taste.ts';

export interface SchedulerOptions {
	/** How often to look for due sources. Default one minute. */
	tickMs?: number;
	/** Most sources started per tick. The fetcher's pool limits how many run at once. */
	batchSize?: number;
	/** How often old item content is pruned (retention.ts). Default daily. */
	pruneEveryMs?: number;
	/**
	 * How often to look for users due a taste review (SI-546, taste.ts). Each user gets at most
	 * one a day. Default hourly.
	 */
	tasteEveryMs?: number;
	refresh?: RefreshOptions;
	/** The image cache to keep under its size limit, with the daily pruning (SI-527). */
	imageCache?: ImageCacheSettings | false;
	/** For the retries of failed Raindrop saves (SI-531). */
	raindrop?: RaindropOptions;
	/** For sends to Readwise Reader and MyMind (SI-562). */
	forward?: ForwardOptions;
	now?: () => Date;
	log?: (message: string) => void;
}

// Fetches in flight, shared by the loop and "refresh now", so a source is never fetched twice
// at once. On globalThis so Vite's hot reload in development keeps one map.
const key = Symbol.for('hotaru.inflightFetches');
const store = globalThis as typeof globalThis & { [key]?: Map<string, Promise<RefreshResult>> };
const inflight = () => (store[key] ??= new Map<string, Promise<RefreshResult>>());

/** Fetches a source, or joins the fetch that is already running for it. */
export function refreshOnce(
	db: Db,
	sourceId: string,
	options: RefreshOptions = {}
): Promise<RefreshResult> {
	const running = inflight().get(sourceId);
	if (running) return running;
	const promise = refreshSource(db, sourceId, options).finally(() => inflight().delete(sourceId));
	inflight().set(sourceId, promise);
	return promise;
}

/**
 * Sources to fetch now: due (or never fetched), of a type that is fetched at all (not links
 * added by hand), followed by at least one user who hasn't paused them, and not being fetched
 * already. Most overdue first.
 */
export function dueSources(db: Db, now: Date, limit: number): string[] {
	const running = inflight();
	return db
		.select({ id: sources.id })
		.from(sources)
		.where(
			and(
				or(isNull(sources.nextFetchAt), lte(sources.nextFetchAt, now)),
				inArray(sources.type, polledSourceTypes()),
				sql`exists (select 1 from ${subscriptions} where ${subscriptions.sourceId} = ${sources.id} and ${eq(subscriptions.paused, false)})`
			)
		)
		.orderBy(sql`${sources.nextFetchAt} is not null`, asc(sources.nextFetchAt))
		.limit(limit + running.size)
		.all()
		.map((row) => row.id)
		.filter((id) => !running.has(id))
		.slice(0, limit);
}

export class Scheduler {
	readonly #db: Db;
	readonly #options: Required<Omit<SchedulerOptions, 'refresh' | 'raindrop' | 'forward'>> & {
		refresh: RefreshOptions;
		raindrop: RaindropOptions;
		forward: ForwardOptions;
	};
	#retrying = false;
	#timer: NodeJS.Timeout | undefined;
	#lastPrune = 0;
	#lastTaste = 0;

	constructor(db: Db, options: SchedulerOptions = {}) {
		this.#db = db;
		this.#options = {
			tickMs: options.tickMs ?? 60_000,
			batchSize: options.batchSize ?? 200,
			pruneEveryMs: options.pruneEveryMs ?? 86_400_000,
			tasteEveryMs: options.tasteEveryMs ?? 3_600_000,
			imageCache: options.imageCache ?? false,
			refresh: options.refresh ?? {},
			raindrop: options.raindrop ?? {},
			forward: options.forward ?? {},
			now: options.now ?? (() => new Date()),
			log: options.log ?? ((message) => console.info(`[scheduler] ${message}`))
		};
	}

	get running() {
		return this.#timer !== undefined;
	}

	/** Starts ticking. The first tick runs right away. */
	start() {
		if (this.#timer) return;
		this.#timer = setInterval(() => void this.tick(), this.#options.tickMs);
		// Don't keep a process alive just for the loop (CLI scripts, tests).
		this.#timer.unref();
		void this.tick();
	}

	/** Stops ticking. Fetches already running finish on their own. */
	stop() {
		clearInterval(this.#timer);
		this.#timer = undefined;
	}

	/**
	 * One round: prune old content if it's time, then start the due sources. Resolves when the
	 * started fetches are done, with their results. Never rejects.
	 */
	async tick(): Promise<RefreshResult[]> {
		const now = this.#options.now();
		try {
			if (now.getTime() - this.#lastPrune >= this.#options.pruneEveryMs) {
				this.#lastPrune = now.getTime();
				const pruned = pruneItemContent(this.#db, { now });
				if (pruned) this.#options.log(`pruned the content of ${pruned} old items`);
				const cache = this.#options.imageCache;
				if (cache) {
					// In the background: walking the cache must not hold up the fetches.
					pruneImageCache(cache, now).then(
						({ deleted, bytes }) => {
							if (!deleted) return;
							const mb = Math.round(bytes / 1024 / 1024);
							this.#options.log(`deleted ${deleted} cached images, ${mb} MB left`);
						},
						(error: unknown) => this.#options.log(`image cleanup failed: ${String(error)}`)
					);
				}
			}
			if (now.getTime() - this.#lastTaste >= this.#options.tasteEveryMs) {
				this.#lastTaste = now.getTime();
				try {
					const reviews = runDueTasteReviews(this.#db, now);
					if (reviews) this.#options.log(`stored ${reviews} taste reviews`);
				} catch (error) {
					this.#options.log(`taste reviews failed: ${String(error)}`);
				}
			}
			try {
				// Filter rules past their expiry let their items go (SI-554).
				const back = expireFilterRules(this.#db, now);
				if (back) this.#options.log(`${back} muted items came back from expired filter rules`);
			} catch (error) {
				this.#options.log(`filter rule expiry failed: ${String(error)}`);
			}
			this.#retrySaves(now);
			const due = dueSources(this.#db, now, this.#options.batchSize);
			if (!due.length) return [];
			const results = await Promise.all(
				due.map((id) => refreshOnce(this.#db, id, this.#options.refresh))
			);
			const failed = results.filter((r) => r.outcome === 'failed').length;
			const newItems = results.reduce((n, r) => n + r.newItems, 0);
			this.#options.log(
				`fetched ${results.length} sources: ${newItems} new items, ${failed} failed`
			);
			return results;
		} catch (error) {
			// A closed database on shutdown, or a bug. The next tick tries again.
			this.#options.log(`tick failed: ${(error as Error)?.message ?? error}`);
			return [];
		}
	}

	/**
	 * Saves that are due: queued by rules or the routing, or failed ones whose retry has come.
	 * Raindrop first (SI-531): a Raindrop save can queue the item for Readwise Reader and MyMind
	 * (SI-562). In the background, one run at a time.
	 */
	#retrySaves(now: Date) {
		if (this.#retrying) return;
		this.#retrying = true;
		const log = this.#options.log;
		retryRaindropSaves(this.#db, { now: () => now, ...this.#options.raindrop })
			.then(({ saved, failed }) => {
				if (saved || failed) log(`retried Raindrop saves: ${saved} saved, ${failed} failed`);
			})
			.catch((error: unknown) => log(`Raindrop retries failed: ${String(error)}`))
			.then(() => retryForwards(this.#db, { now: () => now, ...this.#options.forward }))
			.then((result) => {
				if (result && (result.saved || result.failed))
					log(`sent to Readwise and MyMind: ${result.saved} sent, ${result.failed} failed`);
			})
			.catch((error: unknown) => log(`Readwise and MyMind sends failed: ${String(error)}`))
			.finally(() => (this.#retrying = false));
	}
}

/**
 * "Refresh now" for a user: fetches the source right away, if the user follows it.
 * Returns undefined when they don't. The next fetch is scheduled from the result as usual.
 */
export async function refreshForUser(
	db: Db,
	userId: string,
	sourceId: string,
	options: RefreshOptions = {}
): Promise<RefreshResult | undefined> {
	const follows = db
		.select({ id: subscriptions.id })
		.from(subscriptions)
		.where(and(eq(subscriptions.userId, userId), eq(subscriptions.sourceId, sourceId)))
		.get();
	return follows ? refreshOnce(db, sourceId, options) : undefined;
}
