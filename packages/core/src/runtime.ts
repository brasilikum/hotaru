import type Database from 'better-sqlite3';
import { DEFAULT_DATABASE_PATH, openDatabase, runMigrations, type Db } from './db/client.ts';
import { imageCacheSettings, type ImageCacheSettings } from './images/cache.ts';
import { ScreenshotQueue, screenshotSettings } from './images/screenshots.ts';
import { Chat } from './agent/chat.ts';
import { agentToolsExtension } from './agent/extension.ts';
import { chatModels } from './agent/models.ts';
import type { Models } from '@earendil-works/pi-ai/models';
import { userModelKey, usersWithModelKeys } from './services/model-keys.ts';
import { durablePathFor, Pipeline, type PipelineOptions } from './pipeline/pipeline.ts';
import { Scheduler, type SchedulerOptions } from './scheduler/scheduler.ts';
import { upgradeWebSourceUrls } from './feeds/web-page.ts';
import { youtubeProxyLabel } from './feeds/http.ts';
import { Notifier, type NotifierOptions } from './notifications/notifier.ts';

export interface RuntimeOptions {
	/** Path of hotaru.db. Default: DATABASE_PATH, or ./data/hotaru.db. */
	databasePath?: string;
	/**
	 * Run the polling scheduler (SI-522). Only the web server does; CLI scripts and tests
	 * don't, so a script never fetches alongside the server. Default false.
	 */
	scheduler?: boolean | SchedulerOptions;
	/** Options for the push notifications (SI-583), which start with the scheduler or the pipeline. */
	notifier?: NotifierOptions;
}

export interface Runtime {
	db: Db;
	sqlite: Database.Database;
	startedAt: Date;
	scheduler?: Scheduler;
	/** Screenshots for items without an image (SI-543): with the scheduler, when SCREENSHOTS=on. */
	screenshots?: ScreenshotQueue;
	/** Where item images are cached, and how much (SI-527). */
	imageCache: ImageCacheSettings;
	/** The path hotaru.db was opened from. */
	databasePath: string;
	/** The AI item pipeline (SI-533), once startPipeline() has opened it. */
	pipeline?: Pipeline;
	/** The agent chat (SI-547), on the pipeline's pi-durable harness: with startPipeline(). */
	chat?: Chat;
	/**
	 * Push notifications for new items (SI-583): with the scheduler or the pipeline, whichever
	 * starts first. They follow the pipeline's finished items, or arrivals when none runs.
	 */
	notifier?: Notifier;
}

// On globalThis, so Vite's hot reload in development reuses the runtime instead of opening a second one.
const key = Symbol.for('hotaru.runtime');
const store = globalThis as typeof globalThis & { [key]?: Runtime };

/**
 * Starts the core runtime once per process: the app database and the polling scheduler (when
 * asked). The item pipeline starts with startPipeline(). Exactly one process may run it:
 * docs/architecture/decisions/ADR-0001-one-process-runs-web-app-and-pipeline.md
 */
export function startRuntime(options: RuntimeOptions = {}): Runtime {
	const existing = store[key];
	if (existing) return existing;

	const databasePath = options.databasePath ?? process.env.DATABASE_PATH ?? DEFAULT_DATABASE_PATH;
	const { db, sqlite } = openDatabase(databasePath);
	runMigrations(db);
	// Web pages followed before SI-572 get the URL their recipe makes.
	upgradeWebSourceUrls(db);
	const imageCache = imageCacheSettings(
		databasePath === ':memory:' ? DEFAULT_DATABASE_PATH : databasePath
	);
	const runtime: Runtime = { db, sqlite, startedAt: new Date(), imageCache, databasePath };
	if (options.scheduler) {
		runtime.scheduler = new Scheduler(db, {
			imageCache,
			...(options.scheduler === true ? {} : options.scheduler)
		});
		runtime.scheduler.start();
		const proxy = youtubeProxyLabel();
		console.info(
			proxy
				? `[youtube] Requests to YouTube go through YOUTUBE_PROXY_URL (${proxy}).`
				: '[youtube] No YOUTUBE_PROXY_URL: requests to YouTube go out directly.'
		);
		const settings = screenshotSettings();
		if (settings.enabled) {
			runtime.screenshots = new ScreenshotQueue(db, { settings, cache: imageCache });
			runtime.screenshots.start();
		}
		startNotifier(runtime, options.notifier);
	}
	store[key] = runtime;
	return runtime;
}

/** The running runtime. Throws if startRuntime() has not run in this process. */
export function runtime(): Runtime {
	const current = store[key];
	if (!current)
		throw new Error('The core runtime has not been started. Call startRuntime() first.');
	return current;
}

/**
 * Opens the item pipeline (SI-533) on durable.db and starts its loop. Only the web server
 * does: pi-durable allows one writing process per file (ADR-0001). Call once, after
 * startRuntime(); a second call returns the running pipeline.
 */
export async function startPipeline(options: PipelineOptions = {}): Promise<Pipeline> {
	const current = runtime();
	if (current.pipeline) return current.pipeline;
	const pipeline = await Pipeline.open(current.db, {
		durablePath: durablePathFor(current.databasePath),
		models: chatModelsFor(current.db),
		// The chat's tools (SI-549) live in the same harness: one writer per durable.db.
		extensions: [agentToolsExtension(current.db)],
		...options
	});
	current.pipeline = pipeline;
	startNotifier(current);
	// The chat shares the harness: one writer per durable.db (ADR-0001).
	current.chat = new Chat(current.db, { harness: () => pipeline.harness });
	void current.chat.resumeRuns();
	pipeline.start();
	return pipeline;
}

/**
 * Closes the runtime. For tests and shutdown. The pipeline's batches resume at the next start.
 * Without a pipeline (CLI scripts), the database is closed before this returns.
 */
export async function stopRuntime() {
	const current = store[key];
	delete store[key];
	if (!current) return;
	current.scheduler?.stop();
	await current.screenshots?.stop();
	await current.notifier?.stop();
	await current.chat?.close();
	if (current.pipeline) await current.pipeline.close();
	current.sqlite.close();
}

/** Starts the push notifications once per runtime. */
function startNotifier(runtime: Runtime, options: NotifierOptions = {}) {
	if (runtime.notifier) return;
	runtime.notifier = new Notifier(runtime.db, {
		// Without a pipeline that has stages, items never leave it: arrivals notify instead.
		useArrivals: () => !runtime.pipeline?.stages.length,
		...options
	});
	runtime.notifier.start();
}

/**
 * The chat's models, made again only when the users with their own OpenRouter key change
 * (SI-564): pi-durable asks for them at each use. Keys are read when a turn needs one.
 */
function chatModelsFor(db: Db): () => Models {
	let cached: { users: string; models: Models } | undefined;
	return () => {
		const users = usersWithModelKeys(db).sort();
		const key = users.join(',');
		if (cached?.users === key) return cached.models;
		const models = chatModels({
			ownKeys: {
				users: () => users,
				key: (userId) => {
					try {
						return userModelKey(db, userId);
					} catch {
						return null;
					}
				}
			}
		});
		cached = { users: key, models };
		return models;
	};
}
