// The pipeline's state in hotaru.db: which items wait, which batch has them, and what each
// stage did (SI-533). The durable tasks in durable.db drive the work and write here; pages and
// the API only read here. docs/pipeline.md
import { and, desc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { IMMEDIATE, type Db } from '../db/client.ts';
import {
	instanceSettings,
	itemPipeline,
	itemPipelineSteps,
	items,
	pipelineBatches,
	userItems,
	userSettings,
	type PipelineSkipReason,
	type PipelineStatus,
	type PipelineStepStatus
} from '../db/schema.ts';
import { streamEvents } from '../events.ts';
import type { PipelineStage } from './stage.ts';

/** Items per batch: one durable task, one round of each stage. */
export const PIPELINE_BATCH_SIZE = 25;
/** Batches queued or running at once. More items wait in item_pipeline. */
export const PIPELINE_MAX_LIVE_BATCHES = 2;

export interface PipelinePair {
	userId: string;
	itemId: string;
}

const SETTINGS_KEY = 'pipeline';

/**
 * When the pipeline first ran with at least one stage. Items that reached a stream before
 * that are never queued on their own, so turning the pipeline on doesn't pay for the whole
 * history. A re-run still works for them.
 */
export function pipelineEnabledSince(db: Db): Date | undefined {
	const row = db
		.select({ value: instanceSettings.value })
		.from(instanceSettings)
		.where(eq(instanceSettings.key, SETTINGS_KEY))
		.get();
	const since = (row?.value as { enabledSince?: unknown } | undefined)?.enabledSince;
	return typeof since === 'number' ? new Date(since) : undefined;
}

/** Sets the start of the pipeline once, and returns it. */
export function ensurePipelineEnabledSince(db: Db, now: Date): Date {
	db.insert(instanceSettings)
		.values({ key: SETTINGS_KEY, value: { enabledSince: now.getTime() } })
		.onConflictDoNothing()
		.run();
	return pipelineEnabledSince(db) ?? now;
}

/**
 * Queues the items that reached a stream at or after `since` and aren't queued yet. With
 * `userId`, only that user's. Muted items (SI-554) stay out: a rule that lets them go queues them
 * (filters.ts). Returns how many were queued.
 */
export function enqueueArrivals(
	db: Db,
	options: { since: Date; userId?: string; limit?: number }
): number {
	const limit = options.limit ?? 1000;
	const userFilter = options.userId ? sql`and ${userItems.userId} = ${options.userId}` : sql``;
	const result = db.run(sql`
		insert into ${itemPipeline} (user_id, item_id, status)
		select ${userItems.userId}, ${userItems.itemId}, 'queued' from ${userItems}
		where ${userItems.createdAt} >= ${options.since.getTime()} ${userFilter}
		and ${userItems.mutedBy} is null
		and not exists (
			select 1 from ${itemPipeline}
			where ${itemPipeline.userId} = ${userItems.userId} and ${itemPipeline.itemId} = ${userItems.itemId}
		)
		order by ${userItems.createdAt}
		limit ${limit}
		on conflict do nothing`);
	return result.changes;
}

/**
 * Puts queued items into new batches, while fewer than `maxLive` batches are queued or
 * running. Returns the new batches. Their durable tasks are created by the caller.
 */
export function createBatches(
	db: Db,
	options: { size?: number; maxLive?: number } = {}
): { id: string; itemCount: number }[] {
	const size = options.size ?? PIPELINE_BATCH_SIZE;
	const maxLive = options.maxLive ?? PIPELINE_MAX_LIVE_BATCHES;
	return db.transaction((tx) => {
		const created: { id: string; itemCount: number }[] = [];
		let live =
			tx
				.select({ n: sql<number>`count(*)` })
				.from(pipelineBatches)
				.where(inArray(pipelineBatches.status, ['queued', 'running']))
				.get()?.n ?? 0;
		while (live < maxLive) {
			const pairs = tx
				.select({ userId: itemPipeline.userId, itemId: itemPipeline.itemId })
				.from(itemPipeline)
				.where(and(eq(itemPipeline.status, 'queued'), isNull(itemPipeline.batchId)))
				.orderBy(itemPipeline.createdAt)
				.limit(size)
				.all();
			if (!pairs.length) break;
			const batch = tx
				.insert(pipelineBatches)
				.values({ itemCount: pairs.length })
				.returning({ id: pipelineBatches.id })
				.get();
			for (const pair of pairs) {
				tx.update(itemPipeline)
					.set({ batchId: batch.id })
					.where(and(eq(itemPipeline.userId, pair.userId), eq(itemPipeline.itemId, pair.itemId)))
					.run();
			}
			created.push({ id: batch.id, itemCount: pairs.length });
			live++;
		}
		return created;
	}, IMMEDIATE);
}

/** Batches without a durable task yet: new ones, and ones a crash left before the task existed. */
export function batchesWithoutTask(db: Db): string[] {
	return db
		.select({ id: pipelineBatches.id })
		.from(pipelineBatches)
		.where(and(eq(pipelineBatches.status, 'queued'), isNull(pipelineBatches.taskId)))
		.orderBy(pipelineBatches.createdAt)
		.all()
		.map((row) => row.id);
}

export function setBatchTask(db: Db, batchId: string, taskId: number) {
	db.update(pipelineBatches).set({ taskId }).where(eq(pipelineBatches.id, batchId)).run();
}

/** Batches whose task exists and that haven't finished: to check against their task. */
export function liveBatchTasks(db: Db): { id: string; taskId: number }[] {
	return db
		.select({ id: pipelineBatches.id, taskId: pipelineBatches.taskId })
		.from(pipelineBatches)
		.where(
			and(
				inArray(pipelineBatches.status, ['queued', 'running']),
				sql`${pipelineBatches.taskId} is not null`
			)
		)
		.all() as { id: string; taskId: number }[];
}

/** The user and item pairs of a batch. Items deleted since are gone from it. */
export function batchPairs(db: Db, batchId: string): PipelinePair[] {
	return db
		.select({ userId: itemPipeline.userId, itemId: itemPipeline.itemId })
		.from(itemPipeline)
		.where(eq(itemPipeline.batchId, batchId))
		.orderBy(itemPipeline.itemId, itemPipeline.userId)
		.all();
}

/**
 * Marks a batch running, from its task's first phase. Also stores the task's ID, in case the
 * process stopped between creating the task and storing it (setBatchTask).
 */
export function startBatch(db: Db, batchId: string, taskId: number, now: Date): boolean {
	return db.transaction((tx) => {
		// Only a live batch that has no task, or has this one. A finished batch stays finished,
		// for example when a restored older durable.db brings back its task.
		const started = tx
			.update(pipelineBatches)
			.set({
				status: 'running',
				taskId,
				startedAt: sql`coalesce(${pipelineBatches.startedAt}, ${now.getTime()})`
			})
			.where(
				and(
					eq(pipelineBatches.id, batchId),
					inArray(pipelineBatches.status, ['queued', 'running']),
					sql`(${pipelineBatches.taskId} is null or ${pipelineBatches.taskId} = ${taskId})`
				)
			)
			.run();
		if (!started.changes) return false;
		tx.update(itemPipeline)
			.set({ status: 'running', startedAt: now })
			.where(and(eq(itemPipeline.batchId, batchId), eq(itemPipeline.status, 'queued')))
			.run();
		return true;
	}, IMMEDIATE);
}

/** Whether a batch still waits for its task: queued, with none stored. */
export function batchNeedsTask(db: Db, batchId: string): boolean {
	return Boolean(
		db
			.select({ id: pipelineBatches.id })
			.from(pipelineBatches)
			.where(
				and(
					eq(pipelineBatches.id, batchId),
					eq(pipelineBatches.status, 'queued'),
					isNull(pipelineBatches.taskId)
				)
			)
			.get()
	);
}

/** The live batch a task runs, if any. */
export function batchOfTask(db: Db, taskId: number): string | undefined {
	return db
		.select({ id: pipelineBatches.id })
		.from(pipelineBatches)
		.where(
			and(
				eq(pipelineBatches.taskId, taskId),
				inArray(pipelineBatches.status, ['queued', 'running'])
			)
		)
		.get()?.id;
}

export function setBatchStage(db: Db, batchId: string, stage: string | null) {
	db.update(pipelineBatches).set({ stage }).where(eq(pipelineBatches.id, batchId)).run();
}

export interface StepRecord extends PipelinePair {
	stage: string;
	status: PipelineStepStatus;
	reason?: PipelineSkipReason | null;
	error?: string | null;
	note?: string | null;
}

/** The steps the batch's pairs already have. */
export function batchSteps(db: Db, batchId: string): StepRecord[] {
	return db
		.select({
			userId: itemPipelineSteps.userId,
			itemId: itemPipelineSteps.itemId,
			stage: itemPipelineSteps.stage,
			status: itemPipelineSteps.status,
			reason: itemPipelineSteps.reason,
			error: itemPipelineSteps.error,
			note: itemPipelineSteps.note
		})
		.from(itemPipelineSteps)
		.innerJoin(
			itemPipeline,
			and(
				eq(itemPipeline.userId, itemPipelineSteps.userId),
				eq(itemPipeline.itemId, itemPipelineSteps.itemId)
			)
		)
		.where(eq(itemPipeline.batchId, batchId))
		.all();
}

/**
 * Stores step outcomes. An upsert: a stage that runs again overwrites its own rows. Steps of
 * items that left the pipeline meanwhile (deleted, or the user unsubscribed) are dropped.
 */
export function writeSteps(db: Db, steps: StepRecord[], now: Date) {
	if (!steps.length) return;
	db.transaction((tx) => {
		for (const step of steps) {
			const present = tx
				.select({ itemId: itemPipeline.itemId })
				.from(itemPipeline)
				.where(and(eq(itemPipeline.userId, step.userId), eq(itemPipeline.itemId, step.itemId)))
				.get();
			if (!present) continue;
			const values = {
				status: step.status,
				reason: step.reason ?? null,
				error: step.error ?? null,
				note: step.note ?? null,
				finishedAt: now
			};
			tx.insert(itemPipelineSteps)
				.values({ userId: step.userId, itemId: step.itemId, stage: step.stage, ...values })
				.onConflictDoUpdate({
					target: [itemPipelineSteps.userId, itemPipelineSteps.itemId, itemPipelineSteps.stage],
					set: values
				})
				.run();
		}
	}, IMMEDIATE);
}

/** The status an item ends with, from its steps. */
export function pipelineStatusOf(steps: { status: PipelineStepStatus }[]): PipelineStatus {
	if (steps.some((step) => step.status === 'failed')) return 'failed';
	if (steps.some((step) => step.status === 'done')) return 'done';
	return 'skipped';
}

/** Ends a batch: each item gets its status from its steps. */
export function finishBatch(db: Db, batchId: string, now: Date) {
	const steps = batchSteps(db, batchId);
	const byPair = new Map<string, StepRecord[]>();
	for (const step of steps) {
		const key = `${step.userId}\n${step.itemId}`;
		byPair.set(key, [...(byPair.get(key) ?? []), step]);
	}
	const pairs = batchPairs(db, batchId);
	db.transaction((tx) => {
		for (const pair of pairs) {
			const own = byPair.get(`${pair.userId}\n${pair.itemId}`) ?? [];
			const failed = own.find((step) => step.status === 'failed');
			tx.update(itemPipeline)
				.set({
					status: pipelineStatusOf(own),
					error: failed ? `${failed.stage}: ${failed.error ?? 'failed'}` : null,
					finishedAt: now
				})
				.where(and(eq(itemPipeline.userId, pair.userId), eq(itemPipeline.itemId, pair.itemId)))
				.run();
		}
		tx.update(pipelineBatches)
			.set({ status: 'done', stage: null, finishedAt: now })
			.where(eq(pipelineBatches.id, batchId))
			.run();
	}, IMMEDIATE);
	announceReady(pairs);
}

/**
 * Tells the push notifications (SI-583) which items left the pipeline: they are stored, judged
 * and scored, or failed. Each item notifies at most once, so a batch announced twice is harmless.
 */
function announceReady(pairs: PipelinePair[]) {
	if (!pairs.length || !streamEvents.listenerCount('ready')) return;
	const byUser = new Map<string, string[]>();
	for (const pair of pairs)
		byUser.set(pair.userId, [...(byUser.get(pair.userId) ?? []), pair.itemId]);
	for (const [userId, itemIds] of byUser) streamEvents.emit('ready', { userId, itemIds });
}

/** Ends a batch that can't go on (its task failed, was aborted, or is gone). */
export function failBatch(db: Db, batchId: string, error: string, now: Date) {
	// Its items are in the stream all the same, unjudged.
	const pairs = batchPairs(db, batchId);
	db.transaction((tx) => {
		tx.update(itemPipeline)
			.set({ status: 'failed', error, finishedAt: now })
			.where(
				and(eq(itemPipeline.batchId, batchId), inArray(itemPipeline.status, ['queued', 'running']))
			)
			.run();
		tx.update(pipelineBatches)
			.set({ status: 'failed', stage: null, error, finishedAt: now })
			.where(eq(pipelineBatches.id, batchId))
			.run();
	}, IMMEDIATE);
	announceReady(pairs);
}

export type RerunResult = 'queued' | 'busy' | 'not_found';

/**
 * Runs the pipeline for a user's item again, from the first stage: its steps are cleared and
 * the next batch picks it up. Refused while the item is queued or running.
 */
export function rerunItem(db: Db, userId: string, itemId: string): RerunResult {
	return db.transaction((tx) => {
		const own = tx
			.select({ itemId: userItems.itemId })
			.from(userItems)
			.where(and(eq(userItems.userId, userId), eq(userItems.itemId, itemId)))
			.get();
		if (!own) return 'not_found';
		const row = tx
			.select({ status: itemPipeline.status })
			.from(itemPipeline)
			.where(and(eq(itemPipeline.userId, userId), eq(itemPipeline.itemId, itemId)))
			.get();
		if (row && (row.status === 'queued' || row.status === 'running')) return 'busy';
		tx.delete(itemPipelineSteps)
			.where(and(eq(itemPipelineSteps.userId, userId), eq(itemPipelineSteps.itemId, itemId)))
			.run();
		if (row) {
			tx.update(itemPipeline)
				.set({
					status: 'queued',
					batchId: null,
					runs: sql`${itemPipeline.runs} + 1`,
					// Started by hand: the automatic retries start over.
					retries: 0,
					error: null,
					startedAt: null,
					finishedAt: null
				})
				.where(and(eq(itemPipeline.userId, userId), eq(itemPipeline.itemId, itemId)))
				.run();
		} else {
			tx.insert(itemPipeline).values({ userId, itemId, status: 'queued' }).run();
		}
		return 'queued';
	}, IMMEDIATE);
}

/** Statuses a bulk re-run may take: the finished ones that aren't done. */
export const RERUN_STATUSES = ['skipped', 'failed'] as const;

/**
 * Queues every of a user's finished items that aren't done, like “Run again” for each of them:
 * the steps are cleared and the next batch picks it up, from the first stage. Items that left
 * the stream are left out; queued and running ones are never touched. Returns how many.
 */
export function rerunFinishedItems(
	db: Db,
	userId: string,
	statuses: readonly string[] = [...RERUN_STATUSES]
): number {
	const wanted = statuses.filter((status): status is PipelineStatus =>
		(RERUN_STATUSES as readonly string[]).includes(status)
	);
	if (!wanted.length) return 0;
	return db.transaction((tx) => {
		const rows = tx
			.select({ itemId: itemPipeline.itemId })
			.from(itemPipeline)
			.where(
				and(
					eq(itemPipeline.userId, userId),
					inArray(itemPipeline.status, wanted),
					sql`exists (
						select 1 from ${userItems}
						where ${userItems.userId} = ${userId} and ${userItems.itemId} = ${itemPipeline.itemId}
					)`
				)
			)
			.all();
		if (!rows.length) return 0;
		const ids = rows.map((row) => row.itemId);
		tx.delete(itemPipelineSteps)
			.where(and(eq(itemPipelineSteps.userId, userId), inArray(itemPipelineSteps.itemId, ids)))
			.run();
		tx.update(itemPipeline)
			.set({
				status: 'queued',
				batchId: null,
				runs: sql`${itemPipeline.runs} + 1`,
				// Started by hand: the automatic retries start over.
				retries: 0,
				error: null,
				startedAt: null,
				finishedAt: null
			})
			.where(and(eq(itemPipeline.userId, userId), inArray(itemPipeline.itemId, ids)))
			.run();
		return rows.length;
	}, IMMEDIATE);
}

/**
 * A failed item runs again by itself, after a pause that grows: a model that answered nonsense
 * once usually answers properly the next time, and an outage gets time to pass. After the last
 * retry it stays failed until someone runs it again.
 */
export const PIPELINE_RETRY_DELAYS_MS = [2 * 60_000, 5 * 60_000, 15 * 60_000] as const;
export const PIPELINE_MAX_RETRIES = PIPELINE_RETRY_DELAYS_MS.length;

/** When a failed item runs again by itself, or null when it won't (retried enough). */
export function nextRetryAt(row: {
	status: PipelineStatus;
	retries: number;
	finishedAt: Date | null;
}): Date | null {
	const delay = PIPELINE_RETRY_DELAYS_MS[row.retries];
	if (row.status !== 'failed' || delay === undefined || !row.finishedAt) return null;
	return new Date(row.finishedAt.getTime() + delay);
}

/**
 * Queues the failed items whose retry is due, from their first stage, like "Run again" but
 * counted as a retry. Returns how many. The pipeline calls it every round.
 */
export function retryFailedItems(db: Db, now: Date): number {
	return db.transaction((tx) => {
		const due = tx
			.select({
				userId: itemPipeline.userId,
				itemId: itemPipeline.itemId,
				retries: itemPipeline.retries,
				finishedAt: itemPipeline.finishedAt
			})
			.from(itemPipeline)
			.where(
				and(
					eq(itemPipeline.status, 'failed'),
					lt(itemPipeline.retries, PIPELINE_MAX_RETRIES),
					lte(itemPipeline.finishedAt, new Date(now.getTime() - PIPELINE_RETRY_DELAYS_MS[0]))
				)
			)
			.all()
			.filter((row) => {
				const at = nextRetryAt({ ...row, status: 'failed' });
				return at !== null && at <= now;
			});
		for (const row of due) {
			const pair = and(eq(itemPipeline.userId, row.userId), eq(itemPipeline.itemId, row.itemId));
			tx.delete(itemPipelineSteps)
				.where(
					and(eq(itemPipelineSteps.userId, row.userId), eq(itemPipelineSteps.itemId, row.itemId))
				)
				.run();
			tx.update(itemPipeline)
				.set({
					status: 'queued',
					batchId: null,
					runs: sql`${itemPipeline.runs} + 1`,
					retries: sql`${itemPipeline.retries} + 1`,
					error: null,
					startedAt: null,
					finishedAt: null
				})
				.where(and(pair, eq(itemPipeline.status, 'failed')))
				.run();
		}
		return due.length;
	}, IMMEDIATE);
}

export interface ExecutionStep {
	stage: string;
	status: PipelineStepStatus;
	reason: PipelineSkipReason | null;
	error: string | null;
	note: string | null;
	finishedAt: Date;
}

export interface Execution {
	itemId: string;
	title: string | null;
	url: string | null;
	status: PipelineStatus;
	runs: number;
	/** Automatic retries since it last started fresh. */
	retries: number;
	/** When it runs again by itself after failing; null when it won't. */
	retryAt: Date | null;
	error: string | null;
	queuedAt: Date;
	startedAt: Date | null;
	finishedAt: Date | null;
	updatedAt: Date;
	steps: ExecutionStep[];
}

/** Where a page of executions ends: the last row's `updatedAt` and item. */
export interface ExecutionCursor {
	updatedAt: Date;
	itemId: string;
}

export function encodeExecutionCursor(execution: ExecutionCursor): string {
	return `${execution.updatedAt.getTime()}.${execution.itemId}`;
}

export function decodeExecutionCursor(
	value: string | null | undefined
): ExecutionCursor | undefined {
	const match = value?.match(/^(\d+)\.(.+)$/);
	if (!match) return undefined;
	return { updatedAt: new Date(Number(match[1])), itemId: match[2] as string };
}

/**
 * A user's items in the pipeline, most recently changed first, with their steps: the
 * Executions view. Page with `before`, the last row of the previous page (rows of one batch
 * often share their `updatedAt`, so the item breaks ties).
 */
export function listExecutions(
	db: Db,
	userId: string,
	options: { status?: PipelineStatus; limit?: number; before?: ExecutionCursor } = {}
): Execution[] {
	const before = options.before;
	const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
	const rows = db
		.select({
			itemId: itemPipeline.itemId,
			title: items.title,
			url: items.url,
			status: itemPipeline.status,
			runs: itemPipeline.runs,
			retries: itemPipeline.retries,
			error: itemPipeline.error,
			queuedAt: itemPipeline.createdAt,
			startedAt: itemPipeline.startedAt,
			finishedAt: itemPipeline.finishedAt,
			updatedAt: itemPipeline.updatedAt
		})
		.from(itemPipeline)
		.innerJoin(items, eq(items.id, itemPipeline.itemId))
		.where(
			and(
				eq(itemPipeline.userId, userId),
				options.status ? eq(itemPipeline.status, options.status) : undefined,
				before
					? or(
							lt(itemPipeline.updatedAt, before.updatedAt),
							and(
								eq(itemPipeline.updatedAt, before.updatedAt),
								lt(itemPipeline.itemId, before.itemId)
							)
						)
					: undefined
			)
		)
		.orderBy(desc(itemPipeline.updatedAt), desc(itemPipeline.itemId))
		.limit(limit)
		.all();
	if (!rows.length) return [];
	const steps = db
		.select()
		.from(itemPipelineSteps)
		.where(
			and(
				eq(itemPipelineSteps.userId, userId),
				inArray(
					itemPipelineSteps.itemId,
					rows.map((row) => row.itemId)
				)
			)
		)
		// Skipped steps finish in the same millisecond. The row ID keeps them in stage order: a
		// step's row is inserted on its item's first run, and later runs update it in place.
		.orderBy(itemPipelineSteps.finishedAt, sql`rowid`)
		.all();
	return rows.map((row) => ({
		retryAt: nextRetryAt(row),
		...row,
		steps: steps
			.filter((step) => step.itemId === row.itemId)
			.map(({ stage, status, reason, error, note, finishedAt }) => ({
				stage,
				status,
				reason,
				error,
				note,
				finishedAt
			}))
	}));
}

/** How many of a user's items are in each status. */
export function executionCounts(db: Db, userId: string): Record<PipelineStatus, number> {
	const counts: Record<PipelineStatus, number> = {
		queued: 0,
		running: 0,
		done: 0,
		skipped: 0,
		failed: 0
	};
	const rows = db
		.select({ status: itemPipeline.status, n: sql<number>`count(*)` })
		.from(itemPipeline)
		.where(eq(itemPipeline.userId, userId))
		.groupBy(itemPipeline.status)
		.all();
	for (const row of rows) counts[row.status] = row.n;
	return counts;
}

const STAGES_KEY = 'pipelineStages';

/** Which stages are on for a user: their choice, or the stage's default. */
export function pipelineStageSettings(
	db: Db,
	userId: string,
	stages: readonly PipelineStage[]
): Record<string, boolean> {
	const row = db
		.select({ preferences: userSettings.preferences })
		.from(userSettings)
		.where(eq(userSettings.userId, userId))
		.get();
	const stored = row?.preferences?.[STAGES_KEY];
	const chosen = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
	return Object.fromEntries(
		stages.map((stage) => [
			stage.name,
			typeof chosen[stage.name] === 'boolean'
				? (chosen[stage.name] as boolean)
				: stage.defaultEnabled
		])
	);
}

/** Turns stages on or off for a user. Stages not named keep their setting. */
export function setPipelineStages(db: Db, userId: string, patch: Record<string, boolean>) {
	const json = JSON.stringify({ [STAGES_KEY]: patch });
	db.insert(userSettings)
		.values({ userId, preferences: { [STAGES_KEY]: patch } })
		.onConflictDoUpdate({
			target: userSettings.userId,
			// json_patch merges the nested object, so other stages and other preferences stay.
			set: { preferences: sql`json_patch(${userSettings.preferences}, ${json})` }
		})
		.run();
}

export interface StageSetting {
	name: string;
	label: string;
	scope: PipelineStage['scope'];
	paid: boolean;
	enabled: boolean;
}

/** The stages with whether each is on for the user: for the settings and the API. */
export function describeStages(
	db: Db,
	userId: string,
	stages: readonly PipelineStage[]
): StageSetting[] {
	const enabled = pipelineStageSettings(db, userId, stages);
	return stages.map(({ name, label, scope, paid }) => ({
		name,
		label,
		scope,
		paid,
		enabled: enabled[name] ?? false
	}));
}
