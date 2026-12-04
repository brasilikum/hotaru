// OPML imports as background jobs: the subscriptions are written at once, then the new sources
// are fetched for the first time while the user watches the progress.
import { and, inArray, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { sources } from '../db/schema.ts';
import { refreshSources, type RefreshOptions } from '../feeds/refresh.ts';
import { importSubscriptions, readOpml, type OpmlInvalidEntry } from './opml.ts';
import { looksLikeCsv, readTakeoutCsv } from './youtube-takeout.ts';

export interface ImportJob {
	id: string;
	userId: string;
	fileName?: string;
	/** `fetching`: subscriptions are saved, the first fetch of the new sources runs. */
	status: 'fetching' | 'done';
	startedAt: Date;
	finishedAt?: Date;
	/** Feeds in the file, after merging repeated listings. */
	feeds: number;
	added: number;
	/** Feeds the user already followed. */
	skipped: number;
	/** Outlines that couldn't be imported. */
	invalid: OpmlInvalidEntry[];
	fetch: {
		total: number;
		done: number;
		ok: number;
		newItems: number;
		failed: Array<{ title?: string; url: string; error: string }>;
	};
}

export interface StartImportOptions {
	keepTags?: boolean;
	fileName?: string;
	/** Fetch the new sources right away. Default true. */
	fetch?: boolean;
	/** For tests: how to fetch. */
	refresh?: RefreshOptions;
}

/** Jobs kept per user, newest first. Older ones are forgotten. */
const KEPT_PER_USER = 5;

// On globalThis, like the runtime, so Vite's hot reload in development keeps running jobs.
const key = Symbol.for('hotaru.importJobs');
const store = globalThis as typeof globalThis & { [key]?: Map<string, ImportJob[]> };
const jobsByUser = () => (store[key] ??= new Map<string, ImportJob[]>());

/**
 * Imports an OPML file, or YouTube subscriptions from Google Takeout (subscriptions.csv), for a user. The subscriptions are saved before this returns; the first
 * fetch of the sources that have never been fetched continues in the background, and its
 * progress is on the returned job. Throws OpmlError when the file is neither.
 *
 * Jobs live in memory. A restart during the first fetch loses the progress, not the
 * subscriptions: the scheduler (SI-522) fetches the rest.
 */
export function startImport(
	db: Db,
	userId: string,
	xml: string,
	options: StartImportOptions = {}
): ImportJob {
	// Google Takeout's YouTube subscriptions.csv, or OPML from a feed reader (SI-526).
	const contents = looksLikeCsv(xml) ? readTakeoutCsv(xml) : readOpml(xml);
	const result = importSubscriptions(db, userId, contents.entries, { keepTags: options.keepTags });
	const job: ImportJob = {
		id: crypto.randomUUID(),
		userId,
		fileName: options.fileName,
		status: 'fetching',
		startedAt: new Date(),
		feeds: contents.entries.length,
		added: result.added.length,
		skipped: result.skipped.length,
		invalid: [...contents.invalid, ...result.refused],
		fetch: { total: 0, done: 0, ok: 0, newItems: 0, failed: [] }
	};
	const jobs = jobsByUser();
	jobs.set(userId, [job, ...(jobs.get(userId) ?? [])].slice(0, KEPT_PER_USER));

	const titles = new Map(result.added.map((a) => [a.sourceId, a.title]));
	const toFetch = options.fetch === false ? [] : neverFetched(db, [...titles.keys()]);
	job.fetch.total = toFetch.length;
	if (!toFetch.length) {
		finish(job);
		return job;
	}

	void refreshSources(db, toFetch, {
		...options.refresh,
		onResult: (r) => {
			job.fetch.done++;
			job.fetch.newItems += r.newItems;
			if (r.outcome === 'failed') {
				job.fetch.failed.push({
					title: titles.get(r.sourceId),
					url: r.url,
					error: r.error?.message ?? 'Unknown error'
				});
			} else {
				job.fetch.ok++;
			}
		}
	})
		.catch((error: unknown) => {
			// refreshSource records fetch errors itself; this is a bug or a closed database.
			console.error('OPML import: first fetch stopped', error);
		})
		.finally(() => finish(job));
	return job;
}

function finish(job: ImportJob) {
	job.status = 'done';
	job.finishedAt = new Date();
}

/** Of `sourceIds`, those never fetched: a shared source other users follow is already current. */
function neverFetched(db: Db, sourceIds: string[]): string[] {
	const fetched = new Set<string>();
	for (let i = 0; i < sourceIds.length; i += 500) {
		const rows = db
			.select({ id: sources.id })
			.from(sources)
			.where(
				and(isNotNull(sources.lastFetchedAt), inArray(sources.id, sourceIds.slice(i, i + 500)))
			)
			.all();
		for (const row of rows) fetched.add(row.id);
	}
	return sourceIds.filter((id) => !fetched.has(id));
}

/** The user's import, or undefined if it doesn't exist or isn't theirs. */
export function getImportJob(userId: string, jobId: string): ImportJob | undefined {
	return jobsByUser()
		.get(userId)
		?.find((job) => job.id === jobId);
}

/** The user's most recent import in this process. */
export function latestImportJob(userId: string): ImportJob | undefined {
	return jobsByUser().get(userId)?.[0];
}

/** What clients see of a job: everything but the owner. */
export type ImportJobView = Omit<ImportJob, 'userId'>;
export function importJobView(job: ImportJob): ImportJobView {
	const view: Partial<ImportJob> = structuredClone(job);
	delete view.userId;
	return view as ImportJobView;
}

/** Forgets the user's imports, when their account is deleted (SI-563). */
export function forgetImportJobs(userId: string) {
	jobsByUser().delete(userId);
}
