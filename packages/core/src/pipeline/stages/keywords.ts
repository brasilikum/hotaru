// The keywords stage (SI-537): 1–5 keywords on every item the gate let through, reusing the
// user's own keywords where they fit. A `user` stage: the vocabulary, and so the answer, is the
// user's. One GPT-6 Luna call per user and item, on the start of the item's text, like the gate.
// docs/keywords.md
import type { ChatRequest } from '../../ai/openrouter.ts';
import { GATE_TEXT_CHARS, gateItem, type GateItem } from '../../services/gate.ts';
import {
	assignKeywords,
	keywordVocabulary,
	MAX_ITEM_KEYWORDS,
	MAX_KEYWORD_LENGTH,
	normalizeKeyword
} from '../../services/keywords.ts';
import { SUMMARY_LANGUAGES, summarySettings } from '../../services/summaries.ts';
import { eachUnit, type PipelineStage } from '../stage.ts';
import { SUMMARY_MODELS } from './summarize.ts';

/** The keywords stage. A `user` stage: it reuses the user's keywords. */
export function keywordsStage(): PipelineStage {
	return {
		name: 'keywords',
		label: 'Keywords',
		scope: 'user',
		paid: true,
		defaultEnabled: true,
		run: (context, units) =>
			eachUnit(units, async (unit) => {
				const userId = unit.userIds[0] as string;
				const item = gateItem(context.db, userId, unit.itemId);
				if (!item) return { status: 'skipped', note: 'The item left the stream.' };
				if (item.gate === 'filtered' && !item.alwaysShow)
					return { status: 'skipped', note: 'Filtered out by the gate' };

				const vocabulary = keywordVocabulary(context.db, userId);
				const language = keywordLanguage(summarySettings(context.db, userId).language);
				const names = await context.once(unit, 'keywords', async () => {
					const chat = await context.ai.chat(unit, keywordsChat(item, vocabulary, language));
					return keywordsFromChat(chat.model, chat.content);
				});
				const assigned = assignKeywords(context.db, userId, unit.itemId, names, context.now());
				if (!assigned.length) return { status: 'done', note: 'No keywords' };
				return { status: 'done', note: assigned.map((k) => k.name).join(', ') };
			})
	};
}

/**
 * The language new keywords are in: the user's summary language, or English when summaries keep
 * the item's own language. One language keeps "Elections" and "Wahlen" from being two keywords.
 */
export function keywordLanguage(language: keyof typeof SUMMARY_LANGUAGES): string {
	return language === 'original' ? 'English' : SUMMARY_LANGUAGES[language];
}

/**
 * The request. The user's keywords go in the system message, which is the same for all of their
 * items, so the provider can cache it; the item comes last.
 */
export function keywordsChat(item: GateItem, vocabulary: string[], language: string): ChatRequest {
	const system = [
		`You tag news items for a personal news reader with 1 to ${MAX_ITEM_KEYWORDS} keywords: the topics the item is about, so the reader can follow or avoid them. Return JSON only.`,
		'- A keyword is a topic, field, technology, product, company, person or place: 1 to 3 words, at most ' +
			`${MAX_KEYWORD_LENGTH} characters, such as "Svelte", "Climate policy" or "Apple". Not a sentence, not the item's own headline, not a vague word like "News" or "Update".`,
		'- Prefer the reader’s existing keywords below. Use one exactly as written when it fits; add a new keyword only for a topic none of them covers.',
		`- New keywords in ${language}, except names, which stay as they are. Capitalize like a heading in that language.`,
		'- Most items need 2 or 3. Order them from the most central topic.',
		'',
		vocabulary.length
			? `The reader’s keywords:\n${vocabulary.join('\n')}`
			: 'The reader has no keywords yet.'
	].join('\n');
	const text = item.text.slice(0, GATE_TEXT_CHARS);
	return {
		models: SUMMARY_MODELS,
		reasoning: { enabled: false },
		max_tokens: 150,
		response_format: {
			type: 'json_schema',
			json_schema: {
				name: 'item_keywords',
				strict: true,
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['keywords'],
					properties: { keywords: { type: 'array', items: { type: 'string' } } }
				}
			}
		},
		messages: [
			{ role: 'system', content: system },
			{
				role: 'user',
				content: `Source: ${item.sourceTitle}\nTitle: ${item.title}${text ? `\n\n${text}` : ''}`
			}
		]
	};
}

/** The model's keywords, tidied, without duplicates, at most five. Throws on no valid JSON. */
export function keywordsFromChat(model: string, content: string): string[] {
	let answer: unknown;
	try {
		answer = JSON.parse(content);
	} catch {
		throw new Error(`${model} returned no valid JSON.`);
	}
	const list = (answer as { keywords?: unknown } | null)?.keywords;
	const seen = new Map<string, string>();
	for (const raw of Array.isArray(list) ? list : []) {
		if (typeof raw !== 'string') continue;
		const name = normalizeKeyword(raw);
		if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
	}
	return [...seen.values()].slice(0, MAX_ITEM_KEYWORDS);
}
