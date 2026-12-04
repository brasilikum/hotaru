// Topics (SI-552): broader groups over the user's keywords, such as "Art" over "Painting" and
// "Photography", so the masonry view can show a whole field at once. One AI call groups every
// keyword that has items; a keyword is in one topic at most. Grouping again keeps the names
// that still fit, so a topic's address (`/?topic=<id>`) survives. docs/topics.md
import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AiClient, ChatRequest } from '../ai/openrouter.ts';
import { IMMEDIATE, type Db } from '../db/client.ts';
import { aiCalls, itemKeywords, keywords, topics } from '../db/schema.ts';
import { keywordLanguage } from '../pipeline/stages/keywords.ts';
import { SUMMARY_MODELS } from '../pipeline/stages/summarize.ts';
import { MAX_KEYWORDS, normalizeKeyword } from './keywords.ts';
import { summarySettings } from './summaries.ts';

/** The ledger's stage for groupings: Settings → Costs lists them under it. */
export const TOPICS_STAGE = 'topics';
/** Keywords with items needed before grouping them is worth a call. */
export const MIN_TOPIC_KEYWORDS = 5;
/** Topics one grouping makes at most. */
export const MAX_TOPICS = 24;
/** Groupings per user in 24 hours. One costs an estimated $0.002 with 500 keywords. */
export const TOPICS_DAILY_CAP = 10;
/** A grouping is due again after this long, when new keywords are waiting. */
export const REGROUP_AFTER_MS = 86_400_000;
const DAY_MS = 86_400_000;

export type TopicErrorKind = 'too_few' | 'too_many' | 'invalid';

export class TopicError extends Error {
	readonly kind: TopicErrorKind;
	constructor(kind: TopicErrorKind, message: string) {
		super(message);
		this.name = 'TopicError';
		this.kind = kind;
	}
}

export interface TopicKeyword {
	id: string;
	name: string;
	itemCount: number;
}

export interface TopicView {
	id: string;
	name: string;
	/** The user's items with any of its keywords. */
	itemCount: number;
	/** Its keywords, most used first. */
	keywords: TopicKeyword[];
}

export interface TopicsStatus {
	/** When the keywords were last grouped, or null. */
	groupedAt: Date | null;
	/** Keywords with items that are in no topic yet. */
	ungrouped: number;
	/** Whether opening the topics should group them now: never grouped, or new keywords waiting for a day. */
	due: boolean;
}

/**
 * The user's topics with their keywords and item counts, the most items first. Keywords without
 * items are left out; a topic left with none isn't listed.
 */
export function listTopics(db: Db, userId: string): TopicView[] {
	const rows = db
		.select({
			topicId: topics.id,
			topicName: topics.name,
			keywordId: keywords.id,
			keywordName: keywords.name,
			itemCount: sql<number>`(select count(*) from ${itemKeywords} where ${itemKeywords.keywordId} = ${keywords.id})`
		})
		.from(topics)
		.innerJoin(keywords, eq(keywords.topicId, topics.id))
		.where(eq(topics.userId, userId))
		.all();
	const totals = new Map(
		db
			.select({
				topicId: keywords.topicId,
				n: sql<number>`count(distinct ${itemKeywords.itemId})`
			})
			.from(itemKeywords)
			.innerJoin(keywords, eq(keywords.id, itemKeywords.keywordId))
			.where(and(eq(itemKeywords.userId, userId), isNotNull(keywords.topicId)))
			.groupBy(keywords.topicId)
			.all()
			.map((r) => [r.topicId as string, r.n])
	);
	const byId = new Map<string, TopicView>();
	for (const row of rows) {
		if (!row.itemCount) continue;
		let topic = byId.get(row.topicId);
		if (!topic) {
			topic = {
				id: row.topicId,
				name: row.topicName,
				itemCount: totals.get(row.topicId) ?? 0,
				keywords: []
			};
			byId.set(row.topicId, topic);
		}
		topic.keywords.push({ id: row.keywordId, name: row.keywordName, itemCount: row.itemCount });
	}
	const byName = (a: { name: string }, b: { name: string }) =>
		a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
	for (const topic of byId.values())
		topic.keywords.sort((a, b) => b.itemCount - a.itemCount || byName(a, b));
	return [...byId.values()].sort((a, b) => b.itemCount - a.itemCount || byName(a, b));
}

/** One of the user's topics, by id, with its name only. */
export function getTopic(db: Db, userId: string, topicId: string) {
	return db
		.select({ id: topics.id, name: topics.name })
		.from(topics)
		.where(and(eq(topics.userId, userId), eq(topics.id, topicId)))
		.get();
}

/** The user's keywords that have items, most used first, at most MAX_KEYWORDS. */
function usedKeywords(db: Db, userId: string) {
	const count = sql<number>`(select count(*) from ${itemKeywords} where ${itemKeywords.keywordId} = ${keywords.id})`;
	return db
		.select({ id: keywords.id, name: keywords.name, topicId: keywords.topicId, n: count })
		.from(keywords)
		.where(and(eq(keywords.userId, userId), sql`${count} > 0`))
		.orderBy(desc(count))
		.limit(MAX_KEYWORDS)
		.all();
}

/** Groupings in the last 24 hours, and the newest one's time, from the ledger. */
function groupings(db: Db, userId: string, now: Date) {
	const last = db
		.select({ at: aiCalls.createdAt })
		.from(aiCalls)
		.where(and(eq(aiCalls.userId, userId), eq(aiCalls.stage, TOPICS_STAGE)))
		.orderBy(desc(aiCalls.createdAt))
		.limit(1)
		.get();
	const today =
		db
			.select({ n: sql<number>`count(*)` })
			.from(aiCalls)
			.where(
				and(
					eq(aiCalls.userId, userId),
					eq(aiCalls.stage, TOPICS_STAGE),
					gt(aiCalls.createdAt, new Date(now.getTime() - DAY_MS))
				)
			)
			.get()?.n ?? 0;
	return { last: last?.at ?? null, today };
}

/** Whether the keywords were grouped, how many wait for a topic, and whether to group them now. */
export function topicsStatus(db: Db, userId: string, now: Date = new Date()): TopicsStatus {
	const used = usedKeywords(db, userId);
	const ungrouped = used.filter((k) => !k.topicId).length;
	const { last, today } = groupings(db, userId, now);
	const enough = used.length >= MIN_TOPIC_KEYWORDS;
	const due =
		enough &&
		today < TOPICS_DAILY_CAP &&
		(last === null || (ungrouped > 0 && now.getTime() - last.getTime() >= REGROUP_AFTER_MS));
	return { groupedAt: last, ungrouped, due };
}

/**
 * The request: every keyword with items, and the topics the user has, so a grouping again keeps
 * their names where they still fit.
 */
export function topicsChat(names: string[], existing: string[], language: string): ChatRequest {
	const system = [
		'You group the keywords of a personal news reader into broader topics, so the reader can browse a whole field at once, such as "Art" for "Painting", "Photography" and "Museums". Return JSON only.',
		`- Make 4 to ${MAX_TOPICS} topics, fewer when the keywords are alike. A topic is 1 to 3 words, a field or theme, not a single product or person.`,
		'- Put every keyword in exactly one topic, the one it fits best, written exactly as given. A keyword that fits no topic goes in "Other".',
		'- Keep the reader’s current topics where they still fit, with the same name.',
		`- New topic names in ${language}. Capitalize like a heading in that language.`,
		'',
		existing.length
			? `The reader’s current topics:\n${existing.join('\n')}`
			: 'The reader has no topics yet.'
	].join('\n');
	return {
		models: SUMMARY_MODELS,
		reasoning: { enabled: false },
		// About six tokens a keyword, and the names around them.
		max_tokens: 1000 + names.length * 12,
		response_format: {
			type: 'json_schema',
			json_schema: {
				name: 'keyword_topics',
				strict: true,
				schema: {
					type: 'object',
					additionalProperties: false,
					required: ['topics'],
					properties: {
						topics: {
							type: 'array',
							items: {
								type: 'object',
								additionalProperties: false,
								required: ['name', 'keywords'],
								properties: {
									name: { type: 'string' },
									keywords: { type: 'array', items: { type: 'string' } }
								}
							}
						}
					}
				}
			}
		},
		messages: [
			{ role: 'system', content: system },
			{ role: 'user', content: `Keywords:\n${names.join('\n')}` }
		]
	};
}

export interface TopicGroup {
	name: string;
	keywords: string[];
}

/**
 * The model's topics, tidied: names cleaned like keywords, topics with the same name joined, a
 * keyword in its first topic only, empty topics left out, at most MAX_TOPICS. Throws on no
 * valid JSON.
 */
export function topicsFromChat(model: string, content: string): TopicGroup[] {
	let answer: unknown;
	try {
		answer = JSON.parse(content);
	} catch {
		throw new Error(`${model} returned no valid JSON.`);
	}
	const list = (answer as { topics?: unknown } | null)?.topics;
	const groups = new Map<string, TopicGroup>();
	const placed = new Set<string>();
	for (const raw of Array.isArray(list) ? list : []) {
		const { name: rawName, keywords: rawKeywords } = (raw ?? {}) as Record<string, unknown>;
		const name = typeof rawName === 'string' ? normalizeKeyword(rawName) : '';
		if (!name || !Array.isArray(rawKeywords)) continue;
		const group = groups.get(name.toLowerCase()) ?? { name, keywords: [] };
		for (const keyword of rawKeywords) {
			if (typeof keyword !== 'string') continue;
			const key = keyword.trim().toLowerCase();
			if (!key || placed.has(key)) continue;
			placed.add(key);
			group.keywords.push(keyword.trim());
		}
		if (group.keywords.length) groups.set(name.toLowerCase(), group);
	}
	return [...groups.values()].slice(0, MAX_TOPICS);
}

/**
 * Stores a grouping: every keyword of the user goes into the topic that names it, or none.
 * Topics keep their id when the name stays (any case); topics no longer named are deleted.
 * Names that aren't the user's keywords are ignored. Returns the topics stored.
 */
export function applyTopics(db: Db, userId: string, groups: TopicGroup[]): number {
	return db.transaction((tx) => {
		const mine = tx
			.select({ id: keywords.id, name: keywords.name })
			.from(keywords)
			.where(eq(keywords.userId, userId))
			.all();
		const keywordIds = new Map(mine.map((k) => [k.name.toLowerCase(), k.id]));
		const current = tx
			.select({ id: topics.id, name: topics.name })
			.from(topics)
			.where(eq(topics.userId, userId))
			.all();
		const topicIds = new Map(current.map((t) => [t.name.toLowerCase(), t.id]));

		tx.update(keywords).set({ topicId: null }).where(eq(keywords.userId, userId)).run();
		const kept = new Set<string>();
		for (const group of groups) {
			const ids = group.keywords.flatMap((name) => keywordIds.get(name.toLowerCase()) ?? []);
			if (!ids.length) continue;
			let topicId = topicIds.get(group.name.toLowerCase());
			if (topicId) {
				// The model may change the case: "Visual arts" → "Visual Arts".
				tx.update(topics).set({ name: group.name }).where(eq(topics.id, topicId)).run();
			} else {
				topicId = tx
					.insert(topics)
					.values({ userId, name: group.name })
					.returning({ id: topics.id })
					.get().id;
				topicIds.set(group.name.toLowerCase(), topicId);
			}
			kept.add(topicId);
			tx.update(keywords)
				.set({ topicId })
				.where(and(eq(keywords.userId, userId), inArray(keywords.id, ids)))
				.run();
		}
		const gone = current.map((t) => t.id).filter((id) => !kept.has(id));
		if (gone.length) tx.delete(topics).where(inArray(topics.id, gone)).run();
		return kept.size;
	}, IMMEDIATE);
}

export interface GroupTopicsResult {
	topics: number;
	/** Keywords with items the model left out: in no topic. */
	ungrouped: number;
	costUsd: number;
	model: string;
}

/**
 * Groups the user's keywords into topics with one AI call, paid by the user within their budget
 * (BudgetExceededError otherwise). TopicError('too_few') with fewer than MIN_TOPIC_KEYWORDS
 * keywords that have items, ('too_many') after TOPICS_DAILY_CAP groupings in 24 hours.
 */
export async function groupTopics(
	db: Db,
	ai: AiClient,
	userId: string,
	now: Date = new Date()
): Promise<GroupTopicsResult> {
	const used = usedKeywords(db, userId);
	if (used.length < MIN_TOPIC_KEYWORDS)
		throw new TopicError(
			'too_few',
			`Topics need at least ${MIN_TOPIC_KEYWORDS} keywords on items. Hotaru adds them as items arrive.`
		);
	if (groupings(db, userId, now).today >= TOPICS_DAILY_CAP)
		throw new TopicError(
			'too_many',
			`That’s ${TOPICS_DAILY_CAP} groupings in 24 hours. Try again later.`
		);
	const existing = db
		.select({ name: topics.name })
		.from(topics)
		.where(eq(topics.userId, userId))
		.orderBy(sql`lower(${topics.name})`)
		.all()
		.map((t) => t.name);
	const language = keywordLanguage(summarySettings(db, userId).language);
	const names = used.map((k) => k.name);
	const chat = await ai.chat(topicsChat(names, existing, language), {
		userIds: [userId],
		stage: TOPICS_STAGE
	});
	const count = applyTopics(db, userId, topicsFromChat(chat.model, chat.content));
	const ungrouped =
		db
			.select({ n: sql<number>`count(*)` })
			.from(keywords)
			.where(
				and(
					eq(keywords.userId, userId),
					isNull(keywords.topicId),
					inArray(
						keywords.id,
						used.map((k) => k.id)
					)
				)
			)
			.get()?.n ?? 0;
	return { topics: count, ungrouped, costUsd: chat.usage.costUsd, model: chat.model };
}
