// Writing a source's schedule after a fetch.
import { desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { items, sources } from '../db/schema.ts';
import { limitsFromEnv, nextSchedule, type Schedule, type ScheduleLimits } from './interval.ts';

/** Recent items that tell how often a source posts. */
const HISTORY = 20;

export interface ApplyScheduleInput {
	now: Date;
	failed: boolean;
	httpStatus?: number;
	retryAfterMs?: number;
	limits?: ScheduleLimits;
	random?: () => number;
}

/**
 * Sets the source's status, polling interval and next fetch time from its item history and
 * failure count (nextSchedule). Called after every fetch, however it was started.
 */
export function applySchedule(db: Db, sourceId: string, input: ApplyScheduleInput): Schedule {
	const source = db
		.select({ consecutiveFailures: sources.consecutiveFailures })
		.from(sources)
		.where(eq(sources.id, sourceId))
		.get();
	if (!source) throw new Error(`Source ${sourceId} not found`);
	const postDates = db
		.select({ publishedAt: items.publishedAt })
		.from(items)
		.where(eq(items.sourceId, sourceId))
		.orderBy(desc(items.publishedAt))
		.limit(HISTORY)
		.all()
		.map((row) => row.publishedAt);

	const schedule = nextSchedule({
		now: input.now,
		postDates,
		consecutiveFailures: input.failed ? source.consecutiveFailures : 0,
		httpStatus: input.httpStatus,
		retryAfterMs: input.retryAfterMs,
		limits: input.limits ?? limitsFromEnv(),
		random: input.random
	});
	db.update(sources)
		.set({
			status: schedule.status,
			nextFetchAt: schedule.nextFetchAt,
			fetchIntervalSeconds: Math.round(schedule.intervalMs / 1000)
		})
		.where(eq(sources.id, sourceId))
		.run();
	return schedule;
}
