// The durable task that takes one batch through every stage (SI-533). One phase per stage:
// a crash or restart resumes at the stage it was in, and `once()` memos keep the paid calls
// that already finished in that stage from being made again. docs/pipeline.md
import type { Context } from '@earendil-works/chord/context';
import type { JsonValue } from '@earendil-works/chord/json';
import { defineDocFamily, defineTask, type TaskRuntime } from '@earendil-works/pi-durable';
import type { Db } from '../db/client.ts';
import { withinBudget } from '../ai/ledger.ts';
import { BudgetExceededError, type AiClient } from '../ai/openrouter.ts';
import { canUseAi, hasModelKey, NoModelKeyError } from '../services/model-keys.ts';
import type { PipelineSkipReason } from '../db/schema.ts';
import type { PipelineStage, StageContext, StageOutcome, StageUnit } from './stage.ts';
import { errorMessage, failedOutcome } from './stage.ts';
import {
	batchPairs,
	batchSteps,
	failBatch,
	finishBatch,
	pipelineStageSettings,
	setBatchStage,
	startBatch,
	writeSteps,
	type PipelinePair,
	type StepRecord
} from './store.ts';

export const PIPELINE_TASK = 'hotaru.pipeline.batch';

export interface BatchInput {
	batchId: string;
}

export type BatchState =
	| { phase: 'start' }
	/** `stages` is fixed when the batch starts, so a deploy that adds a stage can't shift `index`. */
	| { phase: 'stage'; stages: string[]; index: number }
	| { phase: 'finish' };

export interface BatchResult {
	items: number;
}

/**
 * The task of each batch, by batch ID. Creating a batch's task reads it first, so a batch
 * whose task was created just before a crash doesn't get a second one.
 */
export const BatchTasks = defineDocFamily<{ taskId: number | null }, null>({
	kind: 'hotaru.pipeline.batch-task',
	version: 1,
	scope: 'session',
	family: true,
	initial: () => ({ taskId: null }),
	checkpointWhen: () => true
});

export interface PipelineTaskDeps {
	db: Db;
	stages: readonly PipelineStage[];
	/** Whether a paid stage may run for a user (SI-534). */
	allowPaid: (userId: string, stage: PipelineStage) => boolean | Promise<boolean>;
	/** Model and jev calls, checked against the budget and recorded in the ledger (SI-534). */
	ai: AiClient;
	now: () => Date;
}

type Runtime = TaskRuntime<BatchInput, BatchState, BatchResult, object>;

const pairKey = (pair: PipelinePair) => `${pair.userId}\n${pair.itemId}`;

export function createPipelineTask(deps: PipelineTaskDeps) {
	return defineTask<BatchInput, BatchState, BatchResult>({
		name: PIPELINE_TASK,
		version: 1,
		initial: () => ({ phase: 'start' }),
		phases: {
			start: async (task, runtime, context) => {
				const { batchId } = task.input;
				const taskId = runtime.taskId as unknown as number;
				if (!startBatch(deps.db, batchId, taskId, deps.now())) {
					// The batch is gone, finished, or another task has it (for example after a restore of
					// an older durable.db). Leave it alone.
					await runtime.commit(
						() => ({ status: 'terminal', outcome: { status: 'completed', result: { items: 0 } } }),
						context
					);
					return;
				}
				const stages = deps.stages.map((stage) => stage.name);
				await runtime.commit(
					() => ({
						status: 'running',
						checkpoint: stages.length ? { phase: 'stage', stages, index: 0 } : { phase: 'finish' }
					}),
					context
				);
			},
			stage: async (task, runtime, context) => {
				const { stages, index } = task.state.checkpoint;
				await runStage(deps, task.input.batchId, stages, index, runtime, context);
				const next: BatchState =
					index + 1 < stages.length
						? { phase: 'stage', stages, index: index + 1 }
						: { phase: 'finish' };
				await runtime.commit(() => ({ status: 'running', checkpoint: next }), context);
			},
			finish: async (task, runtime, context) => {
				const { batchId } = task.input;
				const items = batchPairs(deps.db, batchId).length;
				finishBatch(deps.db, batchId, deps.now());
				await runtime.commit(async (tx) => {
					await tx.retireDoc(BatchTasks, batchId);
					return { status: 'terminal', outcome: { status: 'completed', result: { items } } };
				}, context);
			}
		},
		abort: async (task, runtime, context) => {
			failBatch(deps.db, task.input.batchId, 'The batch was stopped.', deps.now());
			await runtime.commit(async (tx) => {
				await tx.retireDoc(BatchTasks, task.input.batchId);
				return { status: 'terminal', outcome: { status: 'aborted' } };
			}, context);
		}
	});
}

/**
 * One stage for a batch. Pairs that already have a step for the stage (an earlier attempt
 * stored it, then the process stopped before the checkpoint) are left alone.
 */
async function runStage(
	deps: PipelineTaskDeps,
	batchId: string,
	stages: string[],
	index: number,
	runtime: Runtime,
	context: Context
) {
	const name = stages[index];
	if (name === undefined) return;
	const stage = deps.stages.find((candidate) => candidate.name === name);
	setBatchStage(deps.db, batchId, name);

	const pairs = batchPairs(deps.db, batchId);
	const steps = batchSteps(deps.db, batchId);
	const earlier = new Set(stages.slice(0, index));
	const stored = new Set(steps.filter((step) => step.stage === name).map(pairKey));
	const failedEarlier = new Set(
		steps.filter((step) => earlier.has(step.stage) && step.status === 'failed').map(pairKey)
	);

	const results: StepRecord[] = [];
	const skip = (pair: PipelinePair, reason: PipelineSkipReason) =>
		results.push({ ...pair, stage: name, status: 'skipped', reason });

	const enabled = new Map<string, Record<string, boolean>>();
	const mayUseAi = new Map<string, boolean>();
	const canPay = (userId: string) => {
		if (!mayUseAi.has(userId)) mayUseAi.set(userId, canUseAi(deps.db, userId));
		return mayUseAi.get(userId) as boolean;
	};
	const runnable: PipelinePair[] = [];
	for (const pair of pairs) {
		if (stored.has(pairKey(pair))) continue;
		if (!stage) {
			// Removed from the code since the batch started.
			skip(pair, 'disabled');
			continue;
		}
		if (!enabled.has(pair.userId))
			enabled.set(pair.userId, pipelineStageSettings(deps.db, pair.userId, deps.stages));
		if (!enabled.get(pair.userId)?.[name]) skip(pair, 'disabled');
		else if (failedEarlier.has(pairKey(pair))) skip(pair, 'upstream_failed');
		// Only admins may use the instance's key (SI-578): a user without a key of their own never
		// joins a paid unit, so no call is made or shared on their behalf.
		else if (stage.paid && !canPay(pair.userId)) skip(pair, 'no_key');
		else if (stage.paid) {
			// A broken budget check fails the pair, not the whole batch.
			let allowed: boolean;
			try {
				allowed = await deps.allowPaid(pair.userId, stage);
			} catch (error) {
				results.push({
					...pair,
					stage: name,
					status: 'failed',
					error: `Budget check failed: ${errorMessage(error)}`
				});
				continue;
			}
			if (allowed) runnable.push(pair);
			else skip(pair, 'budget');
		} else runnable.push(pair);
	}

	if (stage && runnable.length) {
		const units = unitsFor(stage, runnable, (userId) => hasModelKey(deps.db, userId));
		const outcomes = await runUnits(
			deps,
			stage,
			units,
			stageContext(deps, stage, runtime, context)
		);
		// Stopped by close or abort: store nothing, so the stage runs again on resume. Its memos
		// keep the calls that finished.
		runtime.signal.throwIfAborted();
		units.forEach((unit, i) => {
			const outcome = outcomes[i] as StageOutcome;
			for (const userId of unit.userIds) {
				const pair = { userId, itemId: unit.itemId };
				if (outcome.status === 'done')
					results.push({ ...pair, stage: name, status: 'done', note: outcome.note });
				else if (outcome.status === 'skipped')
					results.push({
						...pair,
						stage: name,
						status: 'skipped',
						reason: outcome.reason ?? 'not_applicable',
						note: outcome.note
					});
				else results.push({ ...pair, stage: name, status: 'failed', error: outcome.error });
			}
		});
	}
	writeSteps(deps.db, results, deps.now());
}

/**
 * A `user` stage gets one unit per pair, an `item` stage one per item with all its users who
 * share the instance's key. A user with their own OpenRouter key (SI-564) gets a unit of their
 * own in an `item` stage too, so their calls go out with their key and they pay for them alone.
 */
export function unitsFor(
	stage: PipelineStage,
	pairs: PipelinePair[],
	ownKey: (userId: string) => boolean = () => false
): StageUnit[] {
	if (stage.scope === 'user')
		return pairs.map((pair) => ({ itemId: pair.itemId, userIds: [pair.userId] }));
	const byItem = new Map<string, string[]>();
	const own: StageUnit[] = [];
	for (const pair of pairs) {
		if (ownKey(pair.userId))
			own.push({ itemId: pair.itemId, userIds: [pair.userId], ownKey: pair.userId });
		else byItem.set(pair.itemId, [...(byItem.get(pair.itemId) ?? []), pair.userId]);
	}
	return [...[...byItem].map(([itemId, userIds]) => ({ itemId, userIds })), ...own];
}

async function runUnits(
	deps: PipelineTaskDeps,
	stage: PipelineStage,
	units: StageUnit[],
	context: StageContext
): Promise<StageOutcome[]> {
	let outcomes: StageOutcome[];
	try {
		outcomes = await stage.run(context, units);
	} catch (error) {
		if (context.signal.aborted) throw error;
		if (error instanceof BudgetExceededError) {
			// One user's refusal ended the stage: only units whose users are all over budget are
			// skipped for it. The others fail, so a re-run gives them their turn.
			const now = deps.now();
			return units.map((unit) =>
				unit.userIds.every((userId) => !withinBudget(deps.db, userId, now))
					? failedOutcome(error)
					: { status: 'failed', error: 'The stage stopped: another user is over budget.' }
			);
		}
		if (error instanceof NoModelKeyError) {
			// Someone's key went away while the stage ran (SI-578): only units whose users all may
			// not use AI any more are skipped for it. The others fail, so a re-run gives them their turn.
			return units.map((unit) =>
				unit.userIds.every((userId) => !canUseAi(deps.db, userId))
					? failedOutcome(error)
					: { status: 'failed', error: 'The stage stopped: another user may not use AI.' }
			);
		}
		const outcome = failedOutcome(error);
		return units.map(() => outcome);
	}
	return units.map(
		(_, i) => outcomes[i] ?? { status: 'failed', error: `The stage returned no outcome.` }
	);
}

/**
 * The memo name of a call: the stage, the unit (with its user for a `user` stage, so two users'
 * results for one item never mix) and the stage's own key.
 */
export function memoName(stage: PipelineStage, unit: StageUnit, key: string): string {
	const owner =
		stage.scope === 'user'
			? `${unit.itemId}:${unit.userIds[0] ?? ''}`
			: unit.ownKey
				? `${unit.itemId}:${unit.ownKey}`
				: unit.itemId;
	return JSON.stringify([stage.name, owner, key]);
}

function stageContext(
	deps: PipelineTaskDeps,
	stage: PipelineStage,
	runtime: Runtime,
	context: Context
): StageContext {
	return {
		db: deps.db,
		signal: runtime.signal,
		now: deps.now,
		ai: {
			chat: (unit, request) =>
				deps.ai.chat(request, {
					userIds: unit.userIds,
					stage: stage.name,
					itemId: unit.itemId,
					signal: runtime.signal
				}),
			decide: (unit, request) =>
				deps.ai.decide(request, {
					userIds: unit.userIds,
					stage: stage.name,
					itemId: unit.itemId,
					signal: runtime.signal
				})
		},
		async once<T extends JsonValue>(
			unit: StageUnit,
			key: string,
			call: () => Promise<T>
		): Promise<T> {
			const name = memoName(stage, unit, key);
			const stored = await runtime.memo<T>(name, context);
			if (stored !== undefined) return stored;
			return runtime.memo<T>(name, await call(), context);
		}
	};
}
