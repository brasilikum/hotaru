// The gate stage (SI-539): is the item worth the user's attention? Items it filters out stay
// in search and the Filtered view. The first paid stage: one jev call per user and item, about
// $0.06 per 1,000 items. The same call scores Signal, Facts and Hype (SI-541), also for items
// of "always show" sources, which pass whatever jev says. docs/gate.md, docs/scores.md
import { BudgetExceededError } from '../../ai/openrouter.ts';
import { IMMEDIATE } from '../../db/client.ts';
import { enabledCheckSpecs, storeCheckAnswers } from '../../services/checks.ts';
import {
	GATE_TEXT_CHARS,
	MIN_GATE_TEXT_CHARS,
	gateItem,
	gateSettings,
	passes,
	readerInterests,
	storeGateResult,
	type GateItem,
	type GateResult,
	type Triage
} from '../../services/gate.ts';
import { tasteExamples } from '../../services/taste.ts';
import {
	errorMessage,
	eachUnit,
	type PipelineStage,
	type StageContext,
	type StageUnit
} from '../stage.ts';
import {
	triageChat,
	triageDecision,
	triageFromChat,
	triageFromJev,
	type TriageInput
} from './triage.ts';

const percent = (value: number) => `${Math.round(value * 100)} %`;

export interface GateStageOptions {
	/** Told when jev fails and the fallback answers. Default: console.warn. */
	log?: (message: string) => void;
}

/** The `gate` stage. A `user` stage: the verdict depends on the user's interests and threshold. */
export function gateStage(options: GateStageOptions = {}): PipelineStage {
	const log = options.log ?? console.warn;
	return {
		name: 'gate',
		label: 'Gate',
		scope: 'user',
		paid: true,
		defaultEnabled: true,
		run: (context, units) =>
			eachUnit(units, async (unit) => {
				const userId = unit.userIds[0] as string;
				const item = gateItem(context.db, userId, unit.itemId);
				if (!item) return { status: 'skipped', note: 'The item left the stream.' };
				const now = context.now();

				let result: GateResult;
				let note: string;
				if (item.alwaysShow) {
					// Passes whatever jev says; the call is only for the scores (SI-541).
					const triage =
						item.text.length < MIN_GATE_TEXT_CHARS
							? undefined
							: await context.once(unit, 'triage', () =>
									triageWithFallback(context, unit, triageInput(context, userId, item), log)
								);
					result = { verdict: 'passed', reason: 'always_show', triage };
					note = triage
						? `Always show: scored${fallbackNote(triage)}`
						: 'Always show: too little text to score';
				} else if (item.text.length < MIN_GATE_TEXT_CHARS) {
					// A code rule, no model call. A video has the video itself, so it stays.
					result = { verdict: item.isVideo ? 'passed' : 'filtered', reason: 'empty' };
					note = item.isVideo
						? 'Passed: a video with no text to judge'
						: `Filtered: ${item.text.length} characters of text`;
				} else {
					const triage = await context.once(unit, 'triage', () =>
						triageWithFallback(context, unit, triageInput(context, userId, item), log)
					);
					// The threshold as it is now: the user may have changed it during the call, and a
					// change only re-applies to items that already have a worth. Nothing awaits between
					// this read and the write below.
					const { threshold } = gateSettings(context.db, userId);
					const passed = passes(triage.worth, threshold);
					result = { verdict: passed ? 'passed' : 'filtered', reason: 'worth', triage };
					note = `${passed ? 'Passed' : 'Filtered'}: worth ${percent(triage.worth)}, threshold ${percent(threshold)}${fallbackNote(triage)}`;
				}
				const answers = result.triage?.checks ?? [];
				context.db.transaction((tx) => {
					storeGateResult(tx, userId, unit.itemId, result, now);
					// The user's own checks (SI-567), from the same call.
					if (result.triage)
						storeCheckAnswers(context.db, userId, unit.itemId, result.triage.model, answers, now);
				}, IMMEDIATE);
				if (answers.length)
					note += `, ${answers.length} ${answers.length === 1 ? 'check' : 'checks'}`;
				return { status: 'done', note };
			})
	};
}

const fallbackNote = (triage: Triage) =>
	triage.engine === 'fallback' ? ` (${triage.model}, jev failed)` : '';

/** What jev reads of the item: the start of its text, and the user's interests. */
function triageInput(context: StageContext, userId: string, item: GateItem): TriageInput {
	return {
		title: item.title,
		source: item.sourceTitle,
		publishedAt: item.publishedAt,
		excerpt: item.text.slice(0, GATE_TEXT_CHARS),
		interests: readerInterests(context.db, userId, gateSettings(context.db, userId)),
		// The user's recent votes and labels (SI-546).
		tasteExamples: tasteExamples(context.db, userId, context.now()),
		// The user's own checks (SI-567), asked in the same call.
		checks: enabledCheckSpecs(context.db, userId)
	};
}

/** jev first. When it fails (its endpoint is an alpha), GPT-6 Luna answers the same questions. */
async function triageWithFallback(
	context: StageContext,
	unit: StageUnit,
	input: TriageInput,
	log: (message: string) => void
): Promise<Triage> {
	try {
		const decision = await context.ai.decide(unit, triageDecision(input));
		return triageFromJev(decision.model, decision.answers, input.checks);
	} catch (error) {
		if (error instanceof BudgetExceededError || context.signal.aborted) throw error;
		log(`[gate] jev failed for item ${unit.itemId}, asking the fallback: ${errorMessage(error)}`);
	}
	const chat = await context.ai.chat(unit, triageChat(input));
	return triageFromChat(chat.model, chat.content, input.checks);
}
