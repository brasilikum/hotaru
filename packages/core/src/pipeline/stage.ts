// What a pipeline stage is (SI-533). The stages themselves are their own issues: extract
// (SI-535), summarize (SI-536), gate (SI-539), keywords (SI-537), dedupe (SI-540), score (SI-541),
// rank (SI-542).
import type { JsonValue } from '@earendil-works/chord/json';
import {
	BudgetExceededError,
	type ChatRequest,
	type ChatResult,
	type DecisionRequest,
	type DecisionResult
} from '../ai/openrouter.ts';
import type { Db } from '../db/client.ts';
import { NoModelKeyError } from '../services/model-keys.ts';

/**
 * What a stage works on. An `item` stage runs once per item, for every user it is on for:
 * full text and summaries are the same for everyone. A `user` stage runs once per user and
 * item, because the result depends on the user (their interests, weights, keywords).
 */
export type StageScope = 'item' | 'user';

/** One piece of work for a stage: an item, and the users the result is for. */
export interface StageUnit {
	itemId: string;
	/** One user for a `user` stage, every user the stage is on for in an `item` stage. */
	userIds: string[];
	/**
	 * In an `item` stage: the one user of a unit of their own, because they pay with their own
	 * OpenRouter key (SI-564). Unset: the users share the instance's key.
	 */
	ownKey?: string;
}

/** What a stage did with one unit. */
export type StageOutcome =
	| { status: 'done'; note?: string }
	/**
	 * The stage doesn't apply to this item, for example a summary for an item without text, or
	 * (`reason: 'budget'`) its users are over their monthly AI budget, or (`reason: 'no_key'`) they
	 * may not use AI at all (SI-578).
	 */
	| { status: 'skipped'; reason?: 'budget' | 'no_key'; note?: string }
	| { status: 'failed'; error: string };

export interface StageContext {
	db: Db;
	/** Aborted when the harness closes or the batch is aborted. Pass it to fetch and model calls. */
	signal: AbortSignal;
	/**
	 * Runs `call` once per unit and key in this batch and returns its result. The result is
	 * stored in durable.db before `once` returns, so when the stage runs again after a crash or
	 * restart, the call isn't made again. Wrap every paid call (model, jev) in it. The stage
	 * and the unit (with its user, in a `user` stage) are part of the memo's name, so `key` only
	 * tells apart several calls for one unit, such as 'summary' and 'topics'. The result must be
	 * small JSON.
	 */
	once<T extends JsonValue>(unit: StageUnit, key: string, call: () => Promise<T>): Promise<T>;
	/**
	 * Model and jev calls through OpenRouter, paid by the unit's users and recorded in the cost
	 * ledger (SI-534). A call for users who are all over their budget throws
	 * `BudgetExceededError`, which skips the unit with the reason `budget`. Call it inside
	 * `once()`: `context.once(unit, 'summary', () => context.ai.chat(unit, request))`.
	 */
	ai: StageAi;
	now(): Date;
}

export interface StageAi {
	chat(unit: StageUnit, request: ChatRequest): Promise<ChatResult>;
	decide(unit: StageUnit, request: DecisionRequest): Promise<DecisionResult>;
}

export interface PipelineStage {
	/** Stable ID, stored with every step. Never rename it. */
	name: string;
	/** For people, in the Executions view and the settings. */
	label: string;
	scope: StageScope;
	/** Paid stages are skipped for a user over their budget (SI-534). */
	paid: boolean;
	/** Whether the stage is on for a user who hasn't chosen. */
	defaultEnabled: boolean;
	/**
	 * Runs the stage for a batch's units and returns one outcome per unit, in the same order.
	 * The stage chooses how: one call per unit, or several units in one call. It writes its own
	 * results to hotaru.db as upserts, since it may run again after a crash (conventions.md).
	 * A throw fails every unit of the batch for this stage.
	 */
	run(context: StageContext, units: StageUnit[]): Promise<StageOutcome[]>;
}

/** Runs `work` for every unit, at most `concurrency` at a time, keeping the order. */
export async function eachUnit(
	units: StageUnit[],
	work: (unit: StageUnit) => Promise<StageOutcome>,
	concurrency = 4
): Promise<StageOutcome[]> {
	const outcomes: StageOutcome[] = new Array(units.length);
	let next = 0;
	const worker = async () => {
		while (next < units.length) {
			const index = next++;
			try {
				outcomes[index] = await work(units[index] as StageUnit);
			} catch (error) {
				outcomes[index] = failedOutcome(error);
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(concurrency, units.length) }, worker));
	return outcomes;
}

/** A unit whose work threw: skipped for the budget or a missing key, failed otherwise. */
export function failedOutcome(error: unknown): StageOutcome {
	if (error instanceof BudgetExceededError)
		return { status: 'skipped', reason: 'budget', note: error.message };
	if (error instanceof NoModelKeyError)
		return { status: 'skipped', reason: 'no_key', note: error.message };
	return { status: 'failed', error: errorMessage(error) };
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
