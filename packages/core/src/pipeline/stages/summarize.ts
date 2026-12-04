// The summarize stage (SI-536): a short summary on every card, and a few key points for the
// reader view, by GPT-6 Luna (DeepSeek V4.1 Flash when it fails). Only for items the gate let
// through, and only items with text to summarize: a video needs its transcript. One call per
// item and language, shared by every user who reads that language. docs/summaries.md
import { BudgetExceededError, type ChatRequest } from '../../ai/openrouter.ts';
import {
	MIN_SUMMARY_TEXT_CHARS,
	SUMMARY_LANGUAGES,
	SUMMARY_TEXT_CHARS,
	storeSummary,
	summaryItem,
	summaryReaders,
	type Summary,
	type SummaryItem,
	type SummaryLanguage
} from '../../services/summaries.ts';
import { writtenIn } from '../../services/script.ts';
import { eachUnit, type PipelineStage } from '../stage.ts';

/** The cheapest accurate model for summaries, and its fallback (SI-514). */
export const SUMMARY_MODELS = ['openai/gpt-6-luna', 'deepseek/deepseek-v4.1-flash'];

const MAX_KEY_POINTS = 5;
const MAX_SUMMARY_CHARS = 600;
const MAX_KEY_POINT_CHARS = 300;

/** The `summarize` stage. An `item` stage: a summary is the same for everyone who reads it. */
export function summarizeStage(): PipelineStage {
	return {
		name: 'summarize',
		label: 'Summarize',
		scope: 'item',
		paid: true,
		defaultEnabled: true,
		run: (context, units) =>
			eachUnit(units, async (unit) => {
				const item = summaryItem(context.db, unit.itemId);
				if (!item) return { status: 'skipped', note: 'The item is gone.' };
				const readers = summaryReaders(context.db, unit.itemId, unit.userIds);
				if (!readers.length) return { status: 'skipped', note: 'Filtered out by the gate' };
				if (item.isVideo && !item.hasTranscript)
					return { status: 'skipped', note: 'A video without a transcript' };
				if (item.text.length < MIN_SUMMARY_TEXT_CHARS)
					return { status: 'skipped', note: `Too little text: ${item.text.length} characters` };

				// One call per language, paid by the users who read it.
				const byLanguage = new Map<SummaryLanguage, string[]>();
				for (const { userId, language } of readers)
					byLanguage.set(language, [...(byLanguage.get(language) ?? []), userId]);

				const notes: string[] = [];
				let stored = 0;
				let overBudget = 0;
				for (const [language, userIds] of byLanguage) {
					const payers = { itemId: unit.itemId, userIds };
					const write = (key: string, request: ChatRequest) =>
						context.once(unit, key, async () => {
							const chat = await context.ai.chat(payers, request);
							return summaryFromChat(chat.model, chat.content);
						});
					let summary: Summary;
					try {
						summary = await write(`summary:${language}`, summaryChat(item, language));
						// A model sometimes answers in the item's language, or another one entirely:
						// the other model gets one try, and a summary in the wrong language isn't kept.
						if (!summaryWrittenIn(summary, language)) {
							// The answer names a dated version, such as openai/gpt-6-luna-20261101.
							const [first, second] = SUMMARY_MODELS as [string, string];
							const other = summary.model.startsWith(first) ? second : first;
							summary = await write(`summary:${language}:retry`, {
								...summaryChat(item, language),
								models: [other]
							});
						}
					} catch (error) {
						// Users over their budget get no summary; others who read another language may.
						if (error instanceof BudgetExceededError && byLanguage.size > 1) {
							overBudget++;
							continue;
						}
						throw error;
					}
					if (!summaryWrittenIn(summary, language)) {
						notes.push(`${SUMMARY_LANGUAGES[language]}: written in another language, not kept`);
						continue;
					}
					storeSummary(context.db, unit.itemId, language, summary, context.now());
					stored++;
					notes.push(summaryNote(language, summary));
				}
				if (!stored && overBudget) throw new BudgetExceededError();
				if (!stored) throw new Error(notes.join('; '));
				if (overBudget) notes.push(`${overBudget} language(s) over budget`);
				return { status: 'done', note: notes.join('; ') };
			})
	};
}

/** Whether the summary and its key points are in the language asked for, by their script. */
const summaryWrittenIn = (summary: Summary, language: SummaryLanguage) =>
	language === 'original' || writtenIn([summary.summary, ...summary.keyPoints].join(' '), language);

const summaryNote = (language: SummaryLanguage, summary: Summary) => {
	const from =
		summary.originalLanguage && summary.originalLanguage !== language
			? ` from ${summary.originalLanguage}`
			: '';
	const points = summary.keyPoints.length
		? ` · ${summary.keyPoints.length} key point${summary.keyPoints.length === 1 ? '' : 's'}`
		: '';
	return `${language === 'original' ? 'Original language' : language}${from}${points} (${summary.model})`;
};

/** The request: the benchmark's summary prompt (SI-514), with key points and the language. */
export function summaryChat(item: SummaryItem, language: SummaryLanguage): ChatRequest {
	const inLanguage =
		language === 'original'
			? 'in the language the item is written in'
			: `in ${SUMMARY_LANGUAGES[language]}, even if the item is in another language`;
	const kind = item.isVideo ? 'the transcript of a video' : 'an article';
	const system = [
		`You summarize news items for a personal news reader. The text is ${kind}. Return JSON only.`,
		`- summary: 1 to 3 sentences, at most 60 words, ${inLanguage}. Be concrete: who did what, and why it matters. No preamble ("This article…"), no markdown.`,
		`- key_points: up to ${MAX_KEY_POINTS} short points that add to the summary, one sentence each, ${inLanguage}: facts, numbers, steps, conclusions. An empty list when the text has nothing more.`,
		'- language: the ISO 639-1 code of the language the item is written in, such as "en" or "de".',
		'Use only what the text says.'
	].join('\n');
	return {
		models: SUMMARY_MODELS,
		reasoning: { enabled: false },
		max_tokens: 700,
		response_format: {
			type: 'json_schema',
			json_schema: {
				name: 'item_summary',
				strict: true,
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['summary', 'key_points', 'language'],
					properties: {
						summary: { type: 'string' },
						key_points: { type: 'array', items: { type: 'string' } },
						language: { type: 'string' }
					}
				}
			}
		},
		messages: [
			{ role: 'system', content: system },
			{
				role: 'user',
				// The language again after the text: a long text in another language outweighs the
				// system prompt.
				content: `Source: ${item.sourceTitle}\nTitle: ${item.title}\n\n${item.text.slice(0, SUMMARY_TEXT_CHARS)}\n\n---\nWrite the summary and the key points ${inLanguage}.`
			}
		]
	};
}

/** The model's answer, checked and trimmed. Throws when there is no summary. */
export function summaryFromChat(model: string, content: string): Summary {
	let answer: Record<string, unknown>;
	try {
		answer = JSON.parse(content) as Record<string, unknown>;
	} catch {
		throw new Error(`${model} returned no valid JSON.`);
	}
	const clean = (value: unknown, max: number) =>
		typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
	const summary = clean(answer.summary, MAX_SUMMARY_CHARS);
	if (!summary) throw new Error(`${model} returned no summary.`);
	const keyPoints = (Array.isArray(answer.key_points) ? answer.key_points : [])
		.map((point) => clean(point, MAX_KEY_POINT_CHARS).replace(/^[-•*]\s*/, ''))
		.filter(Boolean)
		.slice(0, MAX_KEY_POINTS);
	const language = clean(answer.language, 10).toLowerCase();
	return {
		model,
		summary,
		keyPoints,
		originalLanguage: /^[a-z]{2}$/.test(language) ? language : null
	};
}
