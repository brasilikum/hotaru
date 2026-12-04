// The triage questions the gate asks (SI-539): the worth gate plus Hype, Facts and Signal, in
// one jev call. The Hotaru prompts from the SI-513 spike (spikes/jev-bench/commands/hotaru/
// triage), not the reference ones, which drop most of my good items. GPT-6 Luna answers the
// same questions when jev fails. docs/gate.md
import type { ChatRequest, DecisionRequest } from '../../ai/openrouter.ts';
import {
	checkFingerprint,
	scaleLevels,
	type CheckResult,
	type CheckSpec
} from '../../services/checks.ts';
import type { Triage } from '../../services/gate.ts';
import type { TasteExample } from '../../services/taste.ts';

export const JEV_MODEL = '~typesafe/jev-latest';
export const FALLBACK_MODEL = 'openai/gpt-6-luna';

const WORTH = {
	instructions:
		'Is the item in `title` and `excerpt` worth the attention of a reader whose interests are listed in `reader_interests`? `taste_examples` lists items the reader liked or disliked.',
	criteria: {
		true: 'Substance the reader would want to see: an article, essay, tutorial, review, analysis, news report or creative work about one of their interests',
		false:
			'Filler: an empty or teaser post, a bare link, an ad or sponsor read, a meme or clip with nothing in it, clickbait, a rumor, or off topic for the reader'
	}
};

const SCORES = {
	hype: {
		instructions:
			"How much of the item in `title` and `excerpt` (the page text) is hype: largely baseless, overhyped, overrated, not driven by true value, exaggerated, heavy opinion or investment bias, or far more popular than its substance? Use `section_keywords.hype` and the reader's `taste_examples` as hints.",
		criteria: ['No hype', 'Some promotional tone', 'Mostly hype', 'Pure hype']
	},
	facts: {
		instructions:
			"How checkable are the claims in `excerpt`, judged from what the text itself shows? A primary source (the maker's own announcement, release notes, a changelog, documentation, code, a paper) or specific, checkable details (versions, numbers, dates, named sources) score high. Claims with no source score low. Score the evidence the text shows, not whether you checked it yourself. Use `section_keywords.facts` as hints.",
		criteria: [
			'No source for its claims',
			'Reported secondhand',
			'Primary source or specific, checkable details',
			'Primary source with code, numbers or a release'
		]
	},
	signal: {
		instructions:
			'How useful, valuable and specifically actionable is the item in `title` and `excerpt` for a reader whose interests are listed in `reader_interests`: something they can learn, use, do or decide because of it? Use `section_keywords.signal` as hints.',
		criteria: ['Not actionable', 'Background only', 'Useful soon', 'Act on it now']
	}
} as const;

type ScoreName = keyof typeof SCORES;
const SCORE_NAMES = Object.keys(SCORES) as ScoreName[];

export interface TriageInput {
	title: string;
	source: string;
	publishedAt: Date;
	/** The item's text, already cut to GATE_TEXT_CHARS. */
	excerpt: string;
	interests: string[];
	/**
	 * Items the user liked or disliked (SI-546): recent votes and labels, so the gate and the
	 * scores lean their way. docs/feedback.md
	 */
	tasteExamples?: TasteExample[];
	/** The user's own checks (SI-567), asked after the four fixed questions. docs/checks.md */
	checks?: CheckSpec[];
}

/** The jev decision request: one call, four questions. */
export function triageDecision(input: TriageInput): DecisionRequest {
	return {
		model: JEV_MODEL,
		state: {
			title: input.title,
			source: input.source,
			published_at: input.publishedAt.toISOString(),
			excerpt: input.excerpt,
			reader_interests: input.interests,
			section_keywords: { hype: [], facts: [], signal: [] },
			taste_examples: input.tasteExamples ?? []
		},
		questions: {
			worth: { type: 'noul', ...WORTH },
			...Object.fromEntries(SCORE_NAMES.map((name) => [name, { type: 'score', ...SCORES[name] }])),
			...checkQuestions(input.checks ?? [])
		}
	};
}

/**
 * A check's questions are keyed by position (`check_1`, `check_1_applies`), not by its ID, and
 * a choice's options as `o1`, `o2`…: plain keys jev surely takes. The answers map back by
 * position.
 */
const checkKey = (index: number) => `check_${index + 1}`;
const optionKey = (index: number) => `o${index + 1}`;

const appliesInstructions = (check: CheckSpec) =>
	`Does this question make sense for the item in \`title\` and \`excerpt\`: “${check.question}”?`;
const APPLIES_CRITERIA = {
	true: 'The item is about something the question asks about, so it has an answer',
	false:
		'The question doesn’t fit the item: it’s about something else, so any answer would be a guess'
};
const askInstructions = (check: CheckSpec) =>
	`For the item in \`title\` and \`excerpt\`: ${check.question}`;

/** The jev questions for the user's checks: a yes/no is one question, the others two. */
export function checkQuestions(list: CheckSpec[]): Record<string, unknown> {
	const questions: Record<string, unknown> = {};
	list.forEach((check, index) => {
		const key = checkKey(index);
		if (check.type !== 'yesno')
			questions[`${key}_applies`] = {
				type: 'noul',
				instructions: appliesInstructions(check),
				criteria: APPLIES_CRITERIA
			};
		questions[key] =
			check.type === 'yesno'
				? {
						type: 'noul',
						instructions: askInstructions(check),
						criteria: { true: check.high ?? 'Yes', false: check.low ?? 'No' }
					}
				: check.type === 'scale'
					? { type: 'score', instructions: askInstructions(check), criteria: scaleLevels(check) }
					: {
							type: 'choice',
							instructions: askInstructions(check),
							criteria: Object.fromEntries(
								(check.options ?? []).map((option, i) => [optionKey(i), option])
							)
						};
	});
	return questions;
}

/** jev's answers to the checks. A check jev didn't answer is left out. */
export function checksFromJev(list: CheckSpec[], answers: Record<string, unknown>): CheckResult[] {
	return list.flatMap((check, index): CheckResult[] => {
		const key = checkKey(index);
		const asked = checkFingerprint(check);
		const main = answers[key] as Record<string, unknown> | undefined;
		const appliesRaw = (answers[`${key}_applies`] as { noul?: unknown } | undefined)?.noul;
		const applies = check.type === 'yesno' ? null : isNumber(appliesRaw) ? clamp(appliesRaw) : null;
		if (check.type !== 'yesno' && applies === null) return [];
		if (check.type === 'yesno')
			return isNumber(main?.noul)
				? [{ checkId: check.id, asked, applies, value: clamp(main.noul), choice: null }]
				: [];
		if (check.type === 'scale') {
			const top = (check.levels ?? 2) - 1;
			return isNumber(main?.score)
				? [{ checkId: check.id, asked, applies, value: clamp(main.score / top), choice: null }]
				: [];
		}
		const chosen = typeof main?.choice === 'string' ? main.choice : '';
		const choice = (check.options ?? []).findIndex((_, i) => optionKey(i) === chosen);
		if (choice < 0) return [];
		const probability = (main?.probabilities as Record<string, unknown> | undefined)?.[chosen];
		return [
			{
				checkId: check.id,
				asked,
				applies,
				value: isNumber(probability) ? clamp(probability) : 1,
				choice
			}
		];
	});
}

const isNumber = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);

/** jev's answers as scores 0–1. Throws when `worth` is missing: the fallback then answers. */
export function triageFromJev(
	model: string,
	answers: Record<string, unknown>,
	checks: CheckSpec[] = []
): Triage {
	const worth = (answers.worth as { noul?: unknown } | undefined)?.noul;
	if (typeof worth !== 'number' || !Number.isFinite(worth))
		throw new Error('jev returned no worth.');
	const score = (name: ScoreName) => {
		const answer = answers[name] as { score?: unknown } | undefined;
		const top = SCORES[name].criteria.length - 1;
		return typeof answer?.score === 'number' && Number.isFinite(answer.score)
			? clamp(answer.score / top)
			: null;
	};
	return {
		model,
		engine: 'jev',
		worth: clamp(worth),
		hype: score('hype'),
		facts: score('facts'),
		signal: score('signal'),
		checks: checksFromJev(checks, answers)
	};
}

const clamp = (value: number) => Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));

/** An instruction without jev's state names and keyword hints, which Luna doesn't get. */
const strip = (text: string) => text.replace(/ Use `section_keywords.*$/, '').replace(/`/g, '');
const levels = (name: ScoreName) =>
	SCORES[name].criteria.map((criterion, i) => `${i} = ${criterion}`).join('; ');

/** The same questions for GPT-6 Luna, as the spike asked them. */
export function triageChat(input: TriageInput): ChatRequest {
	const checks = input.checks ?? [];
	const interests = input.interests.length ? input.interests.join(', ') : 'not stated';
	const system = [
		`You judge one news item for a reader whose interests are: ${interests}. Return JSON only.`,
		`- worth (boolean): ${strip(WORTH.instructions)} true = ${WORTH.criteria.true}. false = ${WORTH.criteria.false}.`,
		...SCORE_NAMES.map(
			(name) =>
				`- ${name} (integer level): ${strip(SCORES[name].instructions)} Levels: ${levels(name)}.`
		),
		...tasteLines(input.tasteExamples),
		...checkLines(checks)
	].join('\n');
	const level = { type: 'integer', minimum: 0, maximum: 3 };
	const own = checkProperties(checks);
	return {
		model: FALLBACK_MODEL,
		reasoning: { enabled: false },
		max_tokens: 200 + 40 * checks.length,
		response_format: {
			type: 'json_schema',
			json_schema: {
				name: 'item_triage',
				strict: true,
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['worth', ...SCORE_NAMES, ...Object.keys(own)],
					properties: {
						worth: { type: 'boolean' },
						hype: level,
						facts: level,
						signal: level,
						...own
					}
				}
			}
		},
		messages: [
			{ role: 'system', content: system },
			{
				role: 'user',
				content: `Source: ${input.source}\nTitle: ${input.title}\n\n${input.excerpt || '(no content)'}`
			}
		]
	};
}

/** The user's checks for GPT-6 Luna, with the same keys as for jev. */
function checkLines(checks: CheckSpec[]): string[] {
	if (!checks.length) return [];
	return [
		'The reader’s own checks:',
		...checks.flatMap((check, index) => {
			const key = checkKey(index);
			const ask = strip(askInstructions(check));
			const applies =
				check.type === 'yesno'
					? []
					: [`- ${key}_applies (boolean): ${strip(appliesInstructions(check))}`];
			const main =
				check.type === 'yesno'
					? `- ${key} (boolean): ${ask} true = ${check.high}, false = ${check.low}.`
					: check.type === 'scale'
						? `- ${key} (integer level): ${ask} Levels: ${scaleLevels(check)
								.map((level, i) => `${i} = ${level}`)
								.join('; ')}.`
						: `- ${key} (one option key): ${ask} Options: ${(check.options ?? [])
								.map((option, i) => `${optionKey(i)} = ${option}`)
								.join('; ')}.`;
			return [...applies, main];
		})
	];
}

/** The JSON schema properties for the checks. */
function checkProperties(checks: CheckSpec[]): Record<string, unknown> {
	const properties: Record<string, unknown> = {};
	checks.forEach((check, index) => {
		const key = checkKey(index);
		if (check.type !== 'yesno') properties[`${key}_applies`] = { type: 'boolean' };
		properties[key] =
			check.type === 'yesno'
				? { type: 'boolean' }
				: check.type === 'scale'
					? { type: 'integer', minimum: 0, maximum: (check.levels ?? 2) - 1 }
					: { type: 'string', enum: (check.options ?? []).map((_, i) => optionKey(i)) };
	});
	return properties;
}

/** The fallback's answers to the checks: whole levels, yes or no as 1 or 0. */
export function checksFromChat(
	checks: CheckSpec[],
	answer: Record<string, unknown>
): CheckResult[] {
	return checks.flatMap((check, index): CheckResult[] => {
		const key = checkKey(index);
		const asked = checkFingerprint(check);
		const main = answer[key];
		const appliesRaw = answer[`${key}_applies`];
		const applies =
			check.type === 'yesno' ? null : appliesRaw === true ? 1 : appliesRaw === false ? 0 : null;
		if (check.type !== 'yesno' && applies === null) return [];
		if (check.type === 'yesno')
			return typeof main === 'boolean'
				? [{ checkId: check.id, asked, applies, value: main ? 1 : 0, choice: null }]
				: [];
		if (check.type === 'scale') {
			const top = (check.levels ?? 2) - 1;
			return isNumber(main)
				? [{ checkId: check.id, asked, applies, value: clamp(main / top), choice: null }]
				: [];
		}
		const choice = (check.options ?? []).findIndex((_, i) => optionKey(i) === main);
		return choice < 0 ? [] : [{ checkId: check.id, asked, applies, value: 1, choice }];
	});
}

/** The user's taste examples for GPT-6 Luna, as jev gets them in `taste_examples`. */
function tasteLines(examples: TasteExample[] | undefined): string[] {
	if (!examples?.length) return [];
	return [
		'Items the reader liked or disliked, as hints:',
		...examples.map((e) => `- ${e.verdict}: "${e.title}" (${e.source})${e.why ? `: ${e.why}` : ''}`)
	];
}

/** The fallback's answer as scores 0–1. Its worth is a yes or no: 1 or 0. */
export function triageFromChat(model: string, content: string, checks: CheckSpec[] = []): Triage {
	let answer: Record<string, unknown>;
	try {
		answer = JSON.parse(content) as Record<string, unknown>;
	} catch {
		throw new Error(`${model} returned no valid JSON.`);
	}
	if (typeof answer.worth !== 'boolean') throw new Error(`${model} returned no worth.`);
	const score = (name: ScoreName) => {
		const value = answer[name];
		return typeof value === 'number' && Number.isFinite(value) ? clamp(value / 3) : null;
	};
	return {
		model,
		engine: 'fallback',
		worth: answer.worth ? 1 : 0,
		hype: score('hype'),
		facts: score('facts'),
		signal: score('signal'),
		checks: checksFromChat(checks, answer)
	};
}
