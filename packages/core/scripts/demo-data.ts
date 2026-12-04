// Demo data on top of real feeds, for screenshots and trying the app with real items (no AI
// calls, no costs). Used by `pnpm db:seed --opml <file> --demo`: see seed.ts.
//
// Fills in what the AI pipeline and a reader would have made: summaries, scores and the gate's
// verdicts, keywords and topics, stories with a claim check, check answers, read, opened,
// starred, voted and labeled items, filter and action rules, saved views, API and feed tokens,
// Raindrop and Readwise connections with saves, taste reviews, an agent chat, more accounts
// and a cost history. Summaries are the items' own first sentences, scores are made up but
// stable (seeded by the item's ID), so a rebuild looks the same for the same items.
//
// Runs once per database: a second run does nothing (instance setting `demo_seeded`).
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../src/db/client.ts';
import {
	actionRules,
	agentActions,
	aiCalls,
	instanceSettings,
	integrations,
	itemPipeline,
	itemPipelineSteps,
	itemSaves,
	items,
	keywords,
	pipelineBatches,
	sources,
	storyFollows,
	subscriptions,
	tasteChanges,
	tasteReviews,
	userItems,
	type FilterCondition
} from '../src/db/schema.ts';
import { Chat } from '../src/agent/chat.ts';
import { saveView } from '../src/agent/views.ts';
import type { Auth } from '../src/auth/auth.ts';
import { createAccount } from '../src/auth/users.ts';
import { encryptSecret } from '../src/crypto/secrets.ts';
import { durablePathFor, Pipeline } from '../src/pipeline/pipeline.ts';
import { PIPELINE_MAX_RETRIES } from '../src/pipeline/store.ts';
import { JEV_MODEL } from '../src/pipeline/stages/triage.ts';
import { SUMMARY_MODELS } from '../src/pipeline/stages/summarize.ts';
import { setAccountStatus } from '../src/services/accounts.ts';
import { createActionRule } from '../src/services/action-rules.ts';
import { createApiToken } from '../src/services/api-tokens.ts';
import {
	checkFingerprint,
	createCheck,
	storeCheckAnswers,
	type Check
} from '../src/services/checks.ts';
import { rotateFeedToken } from '../src/services/feed-tokens.ts';
import { createFilterRule } from '../src/services/filters.ts';
import { followFeed } from '../src/services/follow.ts';
import { countWords } from '../src/services/item-text.ts';
import { updateItemState } from '../src/services/items.ts';
import { assignKeywords } from '../src/services/keywords.ts';
import { addLink } from '../src/services/links.ts';
import { setQuotaOverrides } from '../src/services/quotas.ts';
import { factsAdjustment, storeResearch } from '../src/services/research.ts';
import { subscribe } from '../src/services/sources.ts';
import { joinStory, storyItem } from '../src/services/stories.ts';
import { MIN_SUMMARY_TEXT_CHARS, storeSummary } from '../src/services/summaries.ts';
import { applyTopics } from '../src/services/topics.ts';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MARKER = 'demo_seeded';
const SUMMARY_MODEL = SUMMARY_MODELS[0]!;
const CHAT_MODEL = 'anthropic/claude-haiku-5.5';

/** A number generator seeded by a string: the same item always gets the same numbers. */
function random(seed: string) {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
	return () => {
		h = (h + 0x6d2b79f5) | 0;
		let t = Math.imul(h ^ (h >>> 15), 1 | h);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const around = (rnd: () => number, mean: number, spread = 0.2) =>
	clamp(mean + (rnd() + rnd() - 1) * spread);

/** What a source's items are like: keywords to pick from, typical scores, language, lean. */
interface Profile {
	keywords: string[];
	signal: number;
	facts: number;
	hype: number;
	/** The items' language, when not English: their summary stays in it. */
	language?: string;
	/** Political lean, 0 left … 1 right; missing: the check doesn't apply. */
	lean?: number;
	/** Index into FORMAT_OPTIONS. */
	format: number;
}

const FORMAT_OPTIONS = ['Tutorial', 'News', 'Opinion', 'Entertainment', 'Explainer'];

/** By a part of the source's URL. */
const PROFILES: [string, Profile][] = [
	[
		'UCSMOQeBJ2RAnuFungnQOxLg',
		{
			keywords: ['Blender', '3D Modeling', 'Open Source', 'Animation', 'Rendering'],
			signal: 0.65,
			facts: 0.7,
			hype: 0.25,
			format: 1
		}
	],
	[
		'earendil.com',
		{
			keywords: ['AI Agents', 'Software Engineering', 'Open Source', 'LLMs', 'Developer Tools'],
			signal: 0.8,
			facts: 0.75,
			hype: 0.15,
			format: 2
		}
	],
	[
		'UC_x36zCEGilGpB1m-V4gmjg',
		{
			keywords: ['AI Agents', 'Claude Code', 'LLMs', 'Coding', 'Developer Tools'],
			signal: 0.6,
			facts: 0.6,
			hype: 0.45,
			format: 0
		}
	],
	[
		'UChpleBmo18P08aKCIgti38g',
		{
			keywords: ['AI Tools', 'LLMs', 'Image Generation', 'OpenAI', 'Google Gemini'],
			signal: 0.5,
			facts: 0.55,
			hype: 0.65,
			format: 1
		}
	],
	[
		'Archdaily',
		{
			keywords: ['Architecture', 'Housing', 'Sustainability', 'Interior Design', 'Urban Planning'],
			signal: 0.55,
			facts: 0.75,
			hype: 0.2,
			format: 1
		}
	],
	[
		'UCJ_2hNMxOzNjviJBiLWHMqg',
		{
			keywords: ['Architecture', 'Urban Planning', 'Housing', 'Cities'],
			signal: 0.7,
			facts: 0.7,
			hype: 0.25,
			format: 4
		}
	],
	[
		'1guu.jp',
		{
			keywords: ['Japan', 'Product Design', 'Graphic Design', 'Typography'],
			signal: 0.5,
			facts: 0.6,
			hype: 0.2,
			language: 'ja',
			format: 1
		}
	],
	[
		'awwwards.com',
		{
			keywords: ['Web Design', 'Typography', 'Animation', 'Portfolio'],
			signal: 0.45,
			facts: 0.5,
			hype: 0.35,
			format: 1
		}
	],
	[
		'UCxcnsr1R5Ge_fbTu5ajt8DQ',
		{ keywords: ['Painting', 'Art', 'Relaxation'], signal: 0.4, facts: 0.5, hype: 0.1, format: 0 }
	],
	[
		'stonetoss.com',
		{ keywords: ['Comics', 'Satire'], signal: 0.3, facts: 0.2, hype: 0.4, lean: 0.85, format: 3 }
	],
	[
		'xkcd.com',
		{ keywords: ['Comics', 'Science', 'Math'], signal: 0.6, facts: 0.5, hype: 0.1, format: 3 }
	],
	[
		'UCqYPhGiB9tkShZorfgcL2lA',
		{
			keywords: ['Health', 'Philosophy', 'Psychology', 'Longevity'],
			signal: 0.7,
			facts: 0.65,
			hype: 0.3,
			format: 4
		}
	],
	[
		'UCialsmUlTRABKPw31VDx1eQ',
		{
			keywords: ['Economics', 'Free Markets', 'Politics', 'History'],
			signal: 0.55,
			facts: 0.6,
			hype: 0.35,
			lean: 0.75,
			format: 2
		}
	],
	[
		'UCSJPFQdZwrOutnmSFYtbstA',
		{
			keywords: ['Movies', 'Film Criticism', 'TV Series'],
			signal: 0.35,
			facts: 0.35,
			hype: 0.6,
			lean: 0.65,
			format: 2
		}
	],
	[
		'UCG6KtMc5WYB-ppxwpaX5CFw',
		{
			keywords: ['Bitcoin', 'Inflation', 'Economics', 'Finance'],
			signal: 0.55,
			facts: 0.6,
			hype: 0.45,
			language: 'de',
			lean: 0.6,
			format: 4
		}
	],
	[
		'UCUR5ybk9ypy0bQx1foGHcbQ',
		{
			keywords: ['Economics', 'Politics', 'Germany', 'Finance'],
			signal: 0.6,
			facts: 0.6,
			hype: 0.4,
			language: 'de',
			lean: 0.6,
			format: 4
		}
	],
	[
		'UCr3cBLTYmIK9kY0F_OdFWFQ',
		{ keywords: ['Comedy', 'Science', 'Dating'], signal: 0.45, facts: 0.4, hype: 0.3, format: 3 }
	],
	[
		'UCT-D0R3QejYhLwy8IsRQxGA',
		{
			keywords: ['Comedy', 'Politics', 'Satire'],
			signal: 0.35,
			facts: 0.3,
			hype: 0.5,
			lean: 0.7,
			format: 3
		}
	],
	[
		'UCh9IfI45mmk59eDvSWtuuhQ',
		{ keywords: ['Comedy', 'Movies', 'Sketches'], signal: 0.35, facts: 0.2, hype: 0.3, format: 3 }
	],
	[
		'UClukAPmJjV0NGa_NpYIH8TA',
		{ keywords: ['Bonsai', 'Gardening', 'Plants'], signal: 0.7, facts: 0.7, hype: 0.15, format: 0 }
	],
	[
		'UCp4oMaqaY0hIoT9jafj1g8g',
		{
			keywords: ['Politics', 'Freedom', 'Economics'],
			signal: 0.4,
			facts: 0.45,
			hype: 0.6,
			lean: 0.8,
			format: 2
		}
	],
	[
		'UCimiUgDLbi6P17BdaCZpVbg',
		{
			keywords: ['Philosophy', 'Science', 'Space'],
			signal: 0.65,
			facts: 0.55,
			hype: 0.25,
			format: 4
		}
	],
	[
		'github.com',
		{
			keywords: ['SvelteKit', 'JavaScript', 'Releases'],
			signal: 0.6,
			facts: 0.9,
			hype: 0.05,
			format: 1
		}
	],
	[
		'svelte.dev',
		{ keywords: ['Blender', 'Releases'], signal: 0.6, facts: 0.85, hype: 0.05, format: 1 }
	]
];
const FALLBACK_PROFILE: Profile = {
	keywords: ['Reading List'],
	signal: 0.6,
	facts: 0.6,
	hype: 0.2,
	format: 4
};

const profileOf = (url: string) =>
	PROFILES.find(([part]) => url.includes(part))?.[1] ?? FALLBACK_PROFILE;

const TOPICS: { name: string; keywords: string[] }[] = [
	{
		name: 'Technology',
		keywords: [
			'AI Agents',
			'LLMs',
			'AI Tools',
			'Claude Code',
			'Coding',
			'Developer Tools',
			'Open Source',
			'Software Engineering',
			'OpenAI',
			'Google Gemini',
			'Image Generation',
			'SvelteKit',
			'JavaScript',
			'Releases'
		]
	},
	{
		name: 'Design & Art',
		keywords: [
			'Blender',
			'3D Modeling',
			'Animation',
			'Rendering',
			'Product Design',
			'Graphic Design',
			'Typography',
			'Web Design',
			'Portfolio',
			'Painting',
			'Art',
			'Design'
		]
	},
	{
		name: 'Architecture & Cities',
		keywords: [
			'Architecture',
			'Housing',
			'Sustainability',
			'Interior Design',
			'Urban Planning',
			'Cities'
		]
	},
	{
		name: 'Economics & Politics',
		keywords: [
			'Economics',
			'Free Markets',
			'Politics',
			'History',
			'Bitcoin',
			'Inflation',
			'Finance',
			'Germany',
			'Freedom'
		]
	},
	{ name: 'Humor', keywords: ['Comics', 'Satire', 'Comedy', 'Sketches', 'Dating'] },
	{
		name: 'Mind & Body',
		keywords: ['Health', 'Philosophy', 'Psychology', 'Longevity', 'Relaxation']
	},
	{ name: 'Science', keywords: ['Science', 'Math', 'Space'] },
	{
		name: 'Culture',
		keywords: ['Movies', 'Film Criticism', 'TV Series', 'Japan', 'Writing', 'Books', 'Productivity']
	},
	{ name: 'Nature', keywords: ['Bonsai', 'Gardening', 'Plants'] }
];

const KEYWORD_WEIGHTS: Record<string, number> = {
	'AI Agents': 60,
	Bonsai: 50,
	Architecture: 40,
	Typography: 30,
	Japan: 25,
	'Image Generation': -10,
	Politics: -20,
	Bitcoin: -30,
	Movies: -40
};

/** Plain text of an item's HTML, good enough for summaries and word counts. */
function plainText(html: string): string {
	return html
		.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
		.replace(/<\/(p|div|li|h\d|br)>|<br\s*\/?>/gi, '\n')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&quot;/g, '"')
		.replace(/&#0?39;|&apos;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
		.replace(/[ \t]+/g, ' ')
		.replace(/\n\s*/g, '\n')
		.replace(/ ([.,;:!?])/g, '$1')
		.trim();
}

/** Sentences a summary can use: no links, hashtags, sponsor lines or timestamps. */
function sentences(text: string): string[] {
	return text
		.split(/(?<=[.!?。])\s+|\n+/)
		.map((s) => s.trim())
		.filter(
			(s) =>
				s.length >= 25 &&
				s.length <= 320 &&
				!/https?:|www\.|#\w|@\w|\d+:\d\d|sponsor|patreon|subscribe|affiliate/i.test(s)
		);
}

const insertSetting = (db: Db, key: string, value: unknown) =>
	db.insert(instanceSettings).values({ key, value }).onConflictDoNothing().run();

export interface DemoOptions {
	db: Db;
	auth: Auth;
	userId: string;
	databasePath: string;
	log?: (message: string) => void;
}

export async function seedDemo({ db, auth, userId, databasePath, log = console.log }: DemoOptions) {
	if (db.select().from(instanceSettings).where(eq(instanceSettings.key, MARKER)).get()) {
		log('Demo data is already there: nothing to do.');
		return;
	}
	const now = new Date();

	// More kinds of source: a GitHub repository's releases, a web page without a feed, links.
	for (const input of [
		{ url: 'https://github.com/sveltejs/kit', tags: ['Tech'] },
		{
			// The Svelte blog has no feed: a recipe reads its list of posts.
			url: 'https://svelte.dev/blog',
			recipe: {
				mode: 'list' as const,
				item: 'article',
				fields: {
					title: 'h2',
					url: 'a@href',
					date: 'time@datetime',
					summary: 'a > p',
					author: '.byline a'
				}
			},
			title: 'Svelte Blog',
			tags: ['Tech']
		}
	]) {
		try {
			await followFeed(db, userId, input);
		} catch (error) {
			log(`  Couldn't follow ${input.url}: ${String(error)}`);
		}
	}
	for (const url of [
		'https://en.wikipedia.org/wiki/Bonsai',
		'https://en.wikipedia.org/wiki/Metabolism_(architecture)',
		'https://en.wikipedia.org/wiki/Wabi-sabi'
	]) {
		try {
			await addLink(db, userId, url);
		} catch (error) {
			log(`  Couldn't add the link ${url}: ${String(error)}`);
		}
	}

	// Every item arrived when it was published, not today, so "new" and the stats look lived in.
	db.run(sql`update ${userItems} set created_at = min(published_at, ${now.getTime()})`);

	// The text the extract stage would have made: the feed's text, or a video's description.
	const allItems = db
		.select({ id: items.id, type: sources.type, content: items.content, excerpt: items.excerpt })
		.from(items)
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.where(isNull(items.text))
		.all();
	for (const item of allItems) {
		const text = plainText(item.content ?? item.excerpt ?? '');
		if (!text) continue;
		db.update(items)
			.set({
				text,
				textSource: item.type === 'youtube' ? 'description' : 'feed',
				wordCount: countWords(text),
				textExtractedAt: now
			})
			.where(eq(items.id, item.id))
			.run();
	}

	// Some sources the reader weighs up or down, two that skip the gate.
	const subs = db
		.select({ id: subscriptions.id, url: sources.url, title: sources.title, sourceId: sources.id })
		.from(subscriptions)
		.innerJoin(sources, eq(sources.id, subscriptions.sourceId))
		.where(eq(subscriptions.userId, userId))
		.all();
	const subByUrl = (part: string) => subs.find((s) => s.url.includes(part));
	for (const [part, patch] of [
		['earendil.com', { weight: 1.5 }],
		['UClukAPmJjV0NGa_NpYIH8TA', { weight: 1.25 }],
		['UCSJPFQdZwrOutnmSFYtbstA', { weight: 0.5 }],
		['xkcd.com', { alwaysShow: true }],
		['stonetoss.com', { alwaysShow: true }],
		['UCxcnsr1R5Ge_fbTu5ajt8DQ', { paused: true }]
	] as const) {
		const sub = subByUrl(part);
		if (sub) db.update(subscriptions).set(patch).where(eq(subscriptions.id, sub.id)).run();
	}

	const checks = createChecks(db, userId);
	const batchId = db
		.insert(pipelineBatches)
		.values({ status: 'done', itemCount: 0, startedAt: now, finishedAt: now })
		.returning({ id: pipelineBatches.id })
		.get().id;

	const stream = readerItems(db, userId);
	let summaries = 0;
	stream.forEach((item, index) => {
		const rnd = random(item.id);
		const profile = profileOf(item.sourceUrl);
		const at = item.createdAt;
		const text = item.text ?? '';
		const alwaysShow = item.alwaysShow;

		// The gate (SI-539) with jev's scores.
		const signal = around(rnd, profile.signal);
		const facts = around(rnd, profile.facts);
		const hype = around(rnd, profile.hype);
		const empty = text.length < 200 && !alwaysShow;
		const worth = empty
			? null
			: clamp(signal * 0.6 + facts * 0.3 - hype * 0.2 + 0.15 + (rnd() - 0.5) * 0.2);
		const filtered = worth !== null && !alwaysShow && worth < 0.3;
		db.update(userItems)
			.set({
				gate: filtered ? 'filtered' : 'passed',
				gateReason: alwaysShow ? 'always_show' : empty ? 'empty' : 'worth',
				worth,
				signal,
				facts,
				hype,
				gateModel: JEV_MODEL,
				gatedAt: new Date(at.getTime() + 2 * 60_000)
			})
			.where(and(eq(userItems.userId, userId), eq(userItems.itemId, item.id)))
			.run();

		// Keywords (SI-537): a few of the source's, and those the title names.
		const fromTitle = TOPICS.flatMap((t) => t.keywords).filter((k) =>
			new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(item.title)
		);
		const picked = [...profile.keywords]
			.sort(() => rnd() - 0.5)
			.slice(0, 2 + Math.floor(rnd() * 2));
		const names = [...new Set([...fromTitle, ...picked])];
		assignKeywords(db, userId, item.id, names, at);

		// The summary (SI-536): the item's own first sentences, in its own language.
		let summarized = false;
		if (text.length >= MIN_SUMMARY_TEXT_CHARS) {
			const lines = sentences(text);
			if (lines.length) {
				storeSummary(
					db,
					item.id,
					profile.language ? 'original' : 'en',
					{
						model: SUMMARY_MODEL,
						summary: lines.slice(0, 2).join(' '),
						keyPoints: text.length > 1500 ? lines.slice(2, 6) : [],
						originalLanguage: profile.language ?? 'en'
					},
					new Date(at.getTime() + 3 * 60_000)
				);
				summarized = true;
				summaries++;
			}
		}

		// Check answers (SI-567).
		const fingerprints = new Map(checks.map((c) => [c.id, checkFingerprint(c)]));
		const sponsored = /sponsor|use code|affiliate/i.test(text);
		storeCheckAnswers(
			db,
			userId,
			item.id,
			JEV_MODEL,
			[
				{
					checkId: checks[0]!.id,
					asked: fingerprints.get(checks[0]!.id)!,
					applies: profile.lean === undefined ? around(rnd, 0.15, 0.2) : around(rnd, 0.85, 0.2),
					value: around(rnd, profile.lean ?? 0.5, 0.25),
					choice: null
				},
				{
					checkId: checks[1]!.id,
					asked: fingerprints.get(checks[1]!.id)!,
					applies: null,
					value: sponsored ? around(rnd, 0.9, 0.1) : around(rnd, 0.08, 0.1),
					choice: null
				},
				{
					checkId: checks[2]!.id,
					asked: fingerprints.get(checks[2]!.id)!,
					applies: around(rnd, 0.9, 0.1),
					value: around(rnd, 0.75, 0.3),
					choice: rnd() < 0.75 ? profile.format : Math.floor(rnd() * FORMAT_OPTIONS.length)
				},
				{
					checkId: checks[3]!.id,
					asked: fingerprints.get(checks[3]!.id)!,
					applies: null,
					value: around(rnd, profile.format === 0 || profile.format === 4 ? 0.7 : 0.4, 0.3),
					choice: null
				}
			],
			new Date(at.getTime() + 2 * 60_000)
		);

		// The pipeline's record (Executions view) and the cost ledger.
		const failed = index % 97 === 13;
		const finished = new Date(at.getTime() + 4 * 60_000);
		db.insert(itemPipeline)
			.values({
				userId,
				itemId: item.id,
				status: failed ? 'failed' : 'done',
				batchId,
				error: failed ? 'summarize: openai/gpt-6-luna answered 429 (rate limited)' : null,
				// Out of automatic retries, so the server doesn't run it again.
				retries: failed ? PIPELINE_MAX_RETRIES : 0,
				startedAt: at,
				finishedAt: finished,
				createdAt: at,
				updatedAt: finished
			})
			.onConflictDoNothing()
			.run();
		const steps: {
			stage: string;
			status: 'done' | 'skipped' | 'failed';
			note?: string;
			reason?: 'not_applicable';
			error?: string;
		}[] = [
			{
				stage: 'extract',
				status: 'done',
				note: `${item.type === 'youtube' ? 'Description' : 'Feed text'}, ${countWords(text)} words`
			},
			{
				stage: 'gate',
				status: 'done',
				note:
					worth === null
						? 'Too little text: shown'
						: `Worth ${Math.round(worth * 100)} %: ${filtered ? 'filtered' : 'passed'}`
			},
			{ stage: 'keywords', status: 'done', note: names.slice(0, 5).join(', ') },
			{ stage: 'dedupe', status: 'done', note: 'No other source reported it' },
			failed
				? {
						stage: 'summarize',
						status: 'failed',
						error: 'openai/gpt-6-luna answered 429 (rate limited)'
					}
				: summarized
					? {
							stage: 'summarize',
							status: 'done',
							note: profile.language ? `In ${profile.language}` : 'In English'
						}
					: {
							stage: 'summarize',
							status: 'skipped',
							reason: 'not_applicable',
							note: 'Too short to summarize'
						},
			{ stage: 'research', status: 'skipped', reason: 'not_applicable', note: 'Not a top item' }
		];
		for (const step of steps)
			db.insert(itemPipelineSteps)
				.values({ userId, itemId: item.id, ...step, finishedAt: finished })
				.onConflictDoNothing()
				.run();
		const calls: [string, 'model' | 'jev', string, number, number, number][] = [
			['gate', 'jev', JEV_MODEL, 900, 40, 0.00011],
			['keywords', 'model', SUMMARY_MODEL, 1400, 60, 0.00042]
		];
		if (summarized || failed) calls.push(['summarize', 'model', SUMMARY_MODEL, 2600, 220, 0.00093]);
		for (const [stage, kind, model, tokensIn, tokensOut, cost] of calls)
			db.insert(aiCalls)
				.values({
					callId: `demo-${stage}-${item.id}`,
					userId,
					stage,
					itemId: item.id,
					kind,
					model,
					tokensIn: Math.round(tokensIn * (0.6 + rnd() * 0.8)),
					tokensOut: Math.round(tokensOut * (0.6 + rnd() * 0.8)),
					costUsd: cost * (0.6 + rnd() * 0.8),
					createdAt: new Date(at.getTime() + 3 * 60_000)
				})
				.onConflictDoNothing()
				.run();
	});
	db.update(pipelineBatches)
		.set({ itemCount: stream.length })
		.where(eq(pipelineBatches.id, batchId))
		.run();

	// Topics (SI-552) over the keywords, and the reader's weights.
	applyTopics(db, userId, TOPICS);
	for (const [name, weight] of Object.entries(KEYWORD_WEIGHTS))
		db.update(keywords)
			.set({ weight })
			.where(and(eq(keywords.userId, userId), sql`lower(${keywords.name}) = lower(${name})`))
			.run();
	db.update(keywords)
		.set({ paused: true })
		.where(and(eq(keywords.userId, userId), eq(keywords.name, 'Dating')))
		.run();

	const storyCount = seedStories(db, userId, stream, now);
	seedReadingState(db, userId, readerItems(db, userId), now);
	seedIntegrations(db, userId, now);
	const { muted } = seedRules(db, userId, subs, now);
	createApiToken(db, userId, { name: 'Laptop CLI', scope: 'write' });
	createApiToken(db, userId, { name: 'n8n cron', scope: 'cron' });
	createApiToken(db, userId, {
		name: 'Browser extension',
		scope: 'subscribe',
		expiresAt: new Date(now.getTime() + 90 * DAY)
	});
	rotateFeedToken(db, userId, 'starred');
	seedViews(db, userId);
	seedTaste(db, userId, subs, now);
	seedCostHistory(db, userId, now);
	await seedChat(db, userId, databasePath, now, log);
	await seedAccounts(db, auth, userId, subs, now);

	insertSetting(db, MARKER, { at: now.getTime() });
	log(
		`Demo data: ${stream.length} items scored, ${summaries} summaries, ${storyCount} stories, ` +
			`${muted} items muted by rules, 2 more accounts.`
	);
}

/** The reader's items with what the demo needs to know of them, newest first. */
function readerItems(db: Db, userId: string) {
	return db
		.select({
			id: items.id,
			title: items.title,
			url: items.url,
			text: items.text,
			publishedAt: items.publishedAt,
			createdAt: userItems.createdAt,
			sourceId: sources.id,
			sourceUrl: sources.url,
			sourceTitle: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
			type: sources.type,
			alwaysShow: subscriptions.alwaysShow,
			signal: userItems.signal,
			worth: userItems.worth,
			facts: userItems.facts,
			hype: userItems.hype,
			gate: userItems.gate,
			videoKind: items.videoKind
		})
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.innerJoin(
			subscriptions,
			and(eq(subscriptions.sourceId, sources.id), eq(subscriptions.userId, userItems.userId))
		)
		.where(eq(userItems.userId, userId))
		.orderBy(sql`${items.publishedAt} desc`)
		.all();
}
type ReaderItem = ReturnType<typeof readerItems>[number];

function createChecks(db: Db, userId: string): Check[] {
	return [
		createCheck(db, userId, {
			name: 'Political lean',
			icon: 'landmark',
			type: 'scale',
			question: 'Is this item politically left or right?',
			low: 'Left',
			high: 'Right',
			levels: 5,
			colors: 'sides'
		}),
		createCheck(db, userId, {
			name: 'Sponsored',
			icon: 'badge-dollar-sign',
			type: 'yesno',
			question: 'Does the item advertise a sponsor or sell something?',
			low: 'No',
			high: 'Yes',
			colors: 'low_good'
		}),
		createCheck(db, userId, {
			name: 'Format',
			icon: 'compass',
			type: 'choice',
			question: 'What kind of item is this?',
			options: FORMAT_OPTIONS
		}),
		createCheck(db, userId, {
			name: 'Beginner friendly',
			icon: 'graduation-cap',
			type: 'yesno',
			question: 'Can someone new to the subject follow it?',
			low: 'No',
			high: 'Yes',
			colors: 'high_good'
		})
	];
}

/**
 * Stories (SI-540): made up from sources on the same subject, their items closest in time. The
 * items don't really report the same thing; it's for the story cards and pages.
 */
function seedStories(db: Db, userId: string, stream: ReaderItem[], now: Date): number {
	const clusters = [
		['UChpleBmo18P08aKCIgti38g', 'UC_x36zCEGilGpB1m-V4gmjg', 'earendil.com'],
		['UCUR5ybk9ypy0bQx1foGHcbQ', 'UCialsmUlTRABKPw31VDx1eQ', 'UCG6KtMc5WYB-ppxwpaX5CFw'],
		['Archdaily', 'UCJ_2hNMxOzNjviJBiLWHMqg'],
		['UCqYPhGiB9tkShZorfgcL2lA', 'UCimiUgDLbi6P17BdaCZpVbg'],
		['UCT-D0R3QejYhLwy8IsRQxGA', 'UCp4oMaqaY0hIoT9jafj1g8g']
	];
	// Items the demo's rules leave in the stream (no Shorts, nothing about Bitcoin), newest first.
	const shown = stream.filter((i) => i.videoKind !== 'short' && !/bitcoin/i.test(i.title));
	const leads: string[] = [];
	for (const parts of clusters) {
		const first = shown.find((i) => i.sourceUrl.includes(parts[0]!));
		if (!first) continue;
		const lead = storyItem(db, first.id);
		if (!lead) continue;
		let joined = 0;
		for (const part of parts.slice(1)) {
			const nearest = shown
				.filter((i) => i.sourceUrl.includes(part))
				.sort(
					(a, b) =>
						Math.abs(a.publishedAt.getTime() - first.publishedAt.getTime()) -
						Math.abs(b.publishedAt.getTime() - first.publishedAt.getTime())
				)[0];
			if (!nearest) continue;
			const at = new Date(Math.max(first.createdAt.getTime(), nearest.createdAt.getTime()) + HOUR);
			joinStory(db, nearest.id, lead, 'jev', 0.78 + (joined++ % 3) * 0.06, at > now ? now : at);
		}
		if (joined) leads.push(first.id);
	}

	for (const leadId of leads) {
		const storyId = db
			.select({ storyId: items.storyId })
			.from(items)
			.where(eq(items.id, leadId))
			.get()?.storyId;
		if (!storyId) continue;
		const members = stream.filter(
			(i) =>
				db.select({ s: items.storyId }).from(items).where(eq(items.id, i.id)).get()?.s === storyId
		);
		for (const member of members)
			db.update(itemPipelineSteps)
				.set({ note: `Joined a story of ${members.length} items` })
				.where(
					and(
						eq(itemPipelineSteps.userId, userId),
						eq(itemPipelineSteps.itemId, member.id),
						eq(itemPipelineSteps.stage, 'dedupe')
					)
				)
				.run();
		// The research sub-agent's claim check (SI-551) of the story's newest item.
		const subject = members.at(0)!;
		const others = members
			.slice(1)
			.map((m) => ({ itemId: m.id, title: m.title, url: m.url, sourceTitle: m.sourceTitle }));
		const claims = [
			{
				text: `The main point of “${subject.title}” holds across sources.`,
				verdict: 'supported' as const,
				note: `${others.length} other sources report the same.`,
				sources: others
			},
			{
				text: 'The numbers quoted are recent and complete.',
				verdict: 'unverified' as const,
				note: 'No other source gives figures.',
				sources: []
			},
			{
				text: 'The outcome is already decided.',
				verdict: 'disputed' as const,
				note: 'Another source calls it still open.',
				sources: others.slice(0, 1)
			}
		];
		storeResearch(
			db,
			userId,
			subject.id,
			{
				claims,
				summary: 'Mostly holds up: the core claim is confirmed elsewhere, one framing is disputed.',
				factsAdjustment: factsAdjustment(claims),
				sourceCount: others.length,
				model: 'deepseek/deepseek-v4.1-flash'
			},
			'auto',
			now
		);
		db.update(itemPipelineSteps)
			.set({
				status: 'done',
				reason: null,
				note: '3 claims: 1 supported, 1 disputed, 1 unverified'
			})
			.where(
				and(
					eq(itemPipelineSteps.userId, userId),
					eq(itemPipelineSteps.itemId, subject.id),
					eq(itemPipelineSteps.stage, 'research')
				)
			)
			.run();
	}
	// The reader follows the first story and hasn't looked since its last update (SI-553).
	const followed =
		leads[0] &&
		db.select({ storyId: items.storyId }).from(items).where(eq(items.id, leads[0])).get()?.storyId;
	if (followed)
		db.insert(storyFollows)
			.values({
				userId,
				storyId: followed,
				followedAt: new Date(now.getTime() - 3 * DAY),
				seenAt: new Date(now.getTime() - 3 * DAY)
			})
			.onConflictDoNothing()
			.run();
	return leads.length;
}

/** Read, opened, starred, voted and labeled items: most of the older ones read, the newest not. */
function seedReadingState(db: Db, userId: string, stream: ReaderItem[], now: Date) {
	for (const item of stream) {
		const rnd = random(`state-${item.id}`);
		const age = now.getTime() - item.publishedAt.getTime();
		const when = (hours: number) =>
			new Date(Math.min(now.getTime() - 60_000, item.createdAt.getTime() + hours * HOUR));
		const signal = item.signal ?? 0.5;
		if (age < 18 * HOUR || item.gate === 'filtered') continue;
		if (rnd() < 0.35 + Math.min(0.45, age / (30 * DAY))) {
			const opened = rnd() < 0.3 + signal * 0.4;
			updateItemState(
				db,
				userId,
				item.id,
				opened ? { opened: true } : { read: true },
				when(1 + rnd() * 30)
			);
		}
		if (signal > 0.62 && rnd() < 0.18)
			updateItemState(db, userId, item.id, { starred: true }, when(2 + rnd() * 30));
		const r = rnd();
		if (signal > 0.6 && r < 0.12) updateItemState(db, userId, item.id, { vote: 1 }, when(3));
		else if (signal < 0.4 && r < 0.12)
			updateItemState(
				db,
				userId,
				item.id,
				{
					vote: -1,
					voteReason: (['topic', 'source', 'clickbait', null] as const)[Math.floor(rnd() * 4)]
				},
				when(3)
			);
		if (rnd() < 0.07) {
			const labels = (['signal', 'facts', 'hype'] as const).filter(
				(l) =>
					(l === 'hype' ? (item.hype ?? 0) : l === 'facts' ? (item.facts ?? 0) : signal) >
					0.5 + (rnd() - 0.5) * 0.3
			);
			updateItemState(
				db,
				userId,
				item.id,
				{ labels: labels.length ? labels : ['signal'] },
				when(4)
			);
		}
	}
}

function seedRules(
	db: Db,
	userId: string,
	subs: { id: string; url: string; sourceId: string }[],
	now: Date
) {
	const source = (part: string) => subs.find((s) => s.url.includes(part))?.sourceId;
	const filter = (
		name: string,
		conditions: FilterCondition[],
		extra: { enabled?: boolean; expiresAt?: Date } = {}
	) => createFilterRule(db, userId, { name, conditions, ...extra }, now);
	const rules = [
		filter('No Shorts', [{ type: 'video', kind: 'short' }]),
		filter('Mute Bitcoin for a week', [{ type: 'text', field: 'title', value: 'Bitcoin' }], {
			expiresAt: new Date(now.getTime() + 7 * DAY)
		}),
		filter('Spoilers', [{ type: 'text', field: 'any', value: 'spoiler' }]),
		...(source('UCp4oMaqaY0hIoT9jafj1g8g')
			? [
					filter(
						'Election coverage',
						[
							{ type: 'source', sourceId: source('UCp4oMaqaY0hIoT9jafj1g8g')! },
							{ type: 'text', field: 'title', value: 'election' }
						],
						{ enabled: false }
					)
				]
			: [])
	];
	const xkcd = source('xkcd.com');
	if (xkcd) {
		const rule = createActionRule(
			db,
			userId,
			{
				name: 'Star every xkcd',
				conditions: [{ type: 'source', sourceId: xkcd }],
				actions: [{ type: 'star' }]
			},
			now
		);
		db.update(actionRules)
			.set({ appliedCount: 4, lastAppliedAt: new Date(now.getTime() - 2 * DAY) })
			.where(eq(actionRules.id, rule.id))
			.run();
	}
	const live = createActionRule(
		db,
		userId,
		{
			name: 'Live streams count as read',
			conditions: [{ type: 'video', kind: 'live' }],
			actions: [{ type: 'read' }]
		},
		now
	);
	db.update(actionRules)
		.set({ appliedCount: 2, lastAppliedAt: new Date(now.getTime() - 5 * DAY) })
		.where(eq(actionRules.id, live.id))
		.run();
	const archdaily = source('Archdaily');
	if (archdaily)
		// Off: the demo's Raindrop token is fake, so saves would fail.
		createActionRule(
			db,
			userId,
			{
				name: 'Houses to Raindrop',
				conditions: [
					{ type: 'source', sourceId: archdaily },
					{ type: 'text', field: 'title', value: 'House' }
				],
				actions: [{ type: 'raindrop', tags: ['architecture', 'houses'] }],
				enabled: false
			},
			now
		);
	return { muted: rules.reduce((n, r) => n + (r.mutedCount ?? 0), 0) };
}

/** Raindrop and Readwise connected with a fake token (forwarding off), and some saves. */
function seedIntegrations(db: Db, userId: string, now: Date) {
	db.insert(integrations)
		.values([
			{
				userId,
				kind: 'raindrop',
				credentials: encryptSecret('demo-raindrop-token-not-real'),
				account: 'Demo Reader',
				settings: { defaultCollectionId: -1, askOnSave: true }
			},
			{
				userId,
				kind: 'readwise',
				credentials: encryptSecret('demo-readwise-token-not-real'),
				account: 'demo@hotaru.local',
				settings: {
					sendOn: [],
					formats: ['long'],
					longReadMinutes: 8,
					location: 'later',
					tags: ['hotaru']
				}
			}
		])
		.onConflictDoNothing()
		.run();
	const starred = db
		.select({ itemId: userItems.itemId, at: userItems.starredAt })
		.from(userItems)
		.where(and(eq(userItems.userId, userId), sql`${userItems.starredAt} is not null`))
		.limit(8)
		.all();
	starred.forEach((s, i) => {
		const failed = i === starred.length - 1;
		db.insert(itemSaves)
			.values({
				userId,
				itemId: s.itemId,
				kind: i % 3 === 2 ? 'readwise' : 'raindrop',
				status: failed ? 'failed' : 'saved',
				remoteId: failed ? null : String(900_000_000 + i * 7919),
				collectionId: i % 3 === 2 ? null : -1,
				target: i % 3 === 2 ? 'later' : null,
				tags: i % 2 ? ['hotaru'] : ['hotaru', 'read-later'],
				error: failed ? 'Raindrop answered 503: Service unavailable' : null,
				attempts: failed ? 6 : 1,
				savedAt: failed ? null : s.at,
				createdAt: s.at ?? now,
				updatedAt: s.at ?? now
			})
			.onConflictDoNothing()
			.run();
	});
}

function seedViews(db: Db, userId: string) {
	const counts = db
		.select({ topic: sql<string>`t.name`, n: sql<number>`count(distinct ik.item_id)` })
		.from(
			sql`item_keywords ik join keywords k on k.id = ik.keyword_id join topics t on t.id = k.topic_id`
		)
		.where(sql`ik.user_id = ${userId}`)
		.groupBy(sql`t.name`)
		.orderBy(sql`2 desc`)
		.all();
	saveView(db, userId, {
		spec: {
			title: 'AI this week',
			blocks: [{ type: 'card_list', topic: 'Technology', since_days: 7, sort: 'signal', limit: 10 }]
		}
	});
	saveView(db, userId, {
		spec: {
			title: 'What I read about',
			blocks: [
				{
					type: 'chart',
					title: 'Items by topic',
					kind: 'bar',
					labels: counts.map((c) => c.topic),
					series: [{ name: 'Items', values: counts.map((c) => c.n) }],
					unit: 'items'
				},
				{ type: 'keyword_cloud', title: 'Keywords', limit: 40 }
			]
		}
	});
	saveView(db, userId, {
		spec: {
			title: 'Architecture worth reading',
			blocks: [{ type: 'card_list', tag: 'Architecture', min_facts: 60, sort: 'facts', limit: 8 }]
		}
	});
}

/** Three weekly taste reviews (SI-546) with applied, proposed and undone changes. */
function seedTaste(
	db: Db,
	userId: string,
	subs: { id: string; url: string; title: string | null }[],
	now: Date
) {
	const keyword = (name: string) =>
		db
			.select({ id: keywords.id })
			.from(keywords)
			.where(and(eq(keywords.userId, userId), eq(keywords.name, name)))
			.get()?.id;
	const sub = (part: string) => subs.find((s) => s.url.includes(part));
	const reviews = [
		{
			weeksAgo: 3,
			votes: 9,
			labels: 4,
			agreement: 0.68,
			summary: 'You voted up AI agent tooling and skipped price talk: AI Agents up, Bitcoin down.',
			changes: [
				['keyword', 'AI Agents', 45, 50, 3, 'applied'],
				['keyword', 'Bitcoin', -20, -25, -2, 'applied']
			]
		},
		{
			weeksAgo: 2,
			votes: 12,
			labels: 6,
			agreement: 0.74,
			summary:
				'More architecture and bonsai, less film criticism. One larger change waits for you.',
			changes: [
				['keyword', 'Bonsai', 40, 45, 2, 'applied'],
				['source', 'UCSJPFQdZwrOutnmSFYtbstA', 1, 0.5, -5, 'applied'],
				['keyword', 'Movies', -30, -35, -2, 'undone']
			]
		},
		{
			weeksAgo: 1,
			votes: 7,
			labels: 3,
			agreement: 0.81,
			summary: 'Your votes agree with the AI more often now. Earendil keeps getting your up-votes.',
			changes: [
				['source', 'earendil.com', 1, 1.5, 4, 'proposed'],
				['keyword', 'Typography', 25, 30, 2, 'applied']
			]
		}
	] as const;
	for (const r of reviews) {
		const until = new Date(now.getTime() - (r.weeksAgo - 1) * 7 * DAY - DAY);
		const reviewId = db
			.insert(tasteReviews)
			.values({
				userId,
				since: new Date(until.getTime() - 7 * DAY),
				until,
				votes: r.votes,
				labels: r.labels,
				agreement: r.agreement,
				summary: r.summary,
				createdAt: until
			})
			.returning({ id: tasteReviews.id })
			.get().id;
		for (const [kind, name, from, to, votes, status] of r.changes) {
			const target = kind === 'keyword' ? keyword(name) : sub(name)?.id;
			if (!target) continue;
			db.insert(tasteChanges)
				.values({
					userId,
					reviewId,
					kind,
					targetId: target,
					name: kind === 'keyword' ? name : (sub(name)?.title ?? name),
					fromWeight: from,
					toWeight: to,
					votes,
					status,
					createdAt: until,
					decidedAt: status === 'undone' ? new Date(until.getTime() + DAY) : null
				})
				.run();
		}
	}
}

/** Chat, topic grouping, web recipe and research calls over the last six weeks, for Costs. */
function seedCostHistory(db: Db, userId: string, now: Date) {
	const rnd = random(`costs-${userId}`);
	for (let day = 42; day >= 0; day--) {
		const at = new Date(now.getTime() - day * DAY - rnd() * 8 * HOUR);
		const calls: [string, number][] = [];
		if (rnd() < 0.45) calls.push(['chat', 0.004 + rnd() * 0.012]);
		if (day % 7 === 0) calls.push(['topics', 0.002 + rnd() * 0.002]);
		if (rnd() < 0.15) calls.push(['research', 0.003 + rnd() * 0.004]);
		if (day === 30) calls.push(['web_recipe', 0.006]);
		calls.forEach(([stage, cost], i) =>
			db
				.insert(aiCalls)
				.values({
					callId: `demo-${stage}-${day}-${i}-${userId}`,
					userId,
					stage,
					kind: 'model',
					model: stage === 'chat' ? CHAT_MODEL : SUMMARY_MODEL,
					tokensIn: Math.round(cost * 2_000_000),
					tokensOut: Math.round(cost * 120_000),
					costUsd: cost,
					createdAt: at
				})
				.onConflictDoNothing()
				.run()
		);
	}
}

/**
 * The agent chat (SI-547): a short conversation written into durable.db as entries, without a
 * model call, and a change the agent asks the reader to confirm (SI-549).
 */
async function seedChat(
	db: Db,
	userId: string,
	databasePath: string,
	now: Date,
	log: (message: string) => void
) {
	const ai = readerItems(db, userId)
		.filter((i) => /earendil|UC_x36zCEGilGpB1m|UChpleBmo18P08aKCIgti38g/.test(i.sourceUrl))
		.sort((a, b) => (b.signal ?? 0) - (a.signal ?? 0))
		.slice(0, 3);
	const t = (minutesAgo: number) => now.getTime() - minutesAgo * 60_000;
	const assistant = (text: string, timestamp: number) => ({
		role: 'assistant' as const,
		content: [{ type: 'text' as const, text }],
		api: 'openai-completions',
		provider: 'openrouter',
		model: CHAT_MODEL,
		usage: {
			input: 3200,
			output: 180,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 3380,
			cost: { input: 0.0032, output: 0.0009, cacheRead: 0, cacheWrite: 0, total: 0.0041 }
		},
		stopReason: 'stop',
		timestamp
	});
	const messages = [
		{
			role: 'user' as const,
			content: 'What were the most interesting AI items this week?',
			timestamp: t(42)
		},
		assistant(
			ai.length
				? `Three stood out, by Signal:\n\n${ai.map((i, n) => `${n + 1}. ${i.title} (${i.sourceTitle})`).join('\n')}\n\nThe first one has the best facts score of the week; the others are more hands-on.`
				: 'Nothing about AI arrived this week.',
			t(41)
		),
		{
			role: 'user' as const,
			content: 'Less politics please, and more about typography.',
			timestamp: t(12)
		},
		assistant(
			'I lowered Politics from −10 to −20. Raising Typography to +50 is a bigger change, so it waits for you to confirm it below.',
			t(11)
		)
	];

	const pipeline = await Pipeline.open(db, {
		durablePath: durablePathFor(databasePath),
		log: () => {}
	});
	try {
		const chat = new Chat(db, { harness: () => pipeline.harness, log: () => {} });
		const conversation = await chat.conversation(userId);
		for (const message of messages)
			await conversation.submit(
				{ type: 'write', entry: { kind: 'hotaru.demo', data: {}, model: [message] } } as never,
				BACKGROUND_CONTEXT
			);
		await chat.close();
	} catch (error) {
		log(`  Couldn't write the chat: ${String(error)}`);
	} finally {
		await pipeline.close();
	}

	db.insert(agentActions)
		.values([
			{
				userId,
				callId: 'demo-call-1',
				tool: 'update_keyword',
				args: { name: 'Politics', weight: -20 },
				summary: 'Politics: weight −10 → −20',
				status: 'applied',
				undo: null,
				createdAt: new Date(t(11)),
				decidedAt: new Date(t(11))
			},
			{
				userId,
				callId: 'demo-call-2',
				tool: 'update_keyword',
				args: { name: 'Typography', weight: 50 },
				summary: 'Typography: weight +30 → +50',
				status: 'pending',
				undo: null,
				createdAt: new Date(t(11))
			},
			{
				userId,
				callId: 'demo-call-0',
				tool: 'add_filter',
				args: { words: 'Bitcoin', days: 7 },
				summary: 'Mute “Bitcoin” in titles for 7 days',
				status: 'applied',
				undo: null,
				createdAt: new Date(t(60 * 24 * 2)),
				decidedAt: new Date(t(60 * 24 * 2))
			}
		])
		.onConflictDoNothing()
		.run();
}

/** A second reader with their own limits and a few shared feeds, and a suspended account. */
async function seedAccounts(
	db: Db,
	auth: Auth,
	adminId: string,
	subs: { url: string }[],
	now: Date
) {
	const password = 'hotaru-dev-password';
	const reader = await createAccount(auth, {
		email: 'alex@hotaru.local',
		name: 'Alex Rivera',
		username: 'alex',
		password,
		role: 'user'
	});
	setQuotaOverrides(db, reader.id, { maxSources: 25, maxAiBudgetUsd: 5 });
	for (const sub of subs.filter((s) =>
		/xkcd|Archdaily|UClukAPmJjV0NGa_NpYIH8TA|earendil|UCimiUgDLbi6P17BdaCZpVbg/.test(s.url)
	))
		subscribe(db, reader.id, {
			type: sub.url.includes('youtube.com') ? 'youtube' : 'rss',
			url: sub.url,
			tags: ['Favorites']
		});
	db.run(
		sql`update ${userItems} set created_at = min(published_at, ${now.getTime()}) where user_id = ${reader.id}`
	);
	for (const item of readerItems(db, reader.id)) {
		const rnd = random(`alex-${item.id}`);
		if (rnd() < 0.5)
			updateItemState(
				db,
				reader.id,
				item.id,
				{ opened: true },
				new Date(Math.min(now.getTime(), item.createdAt.getTime() + 5 * HOUR))
			);
		if (rnd() < 0.06)
			updateItemState(
				db,
				reader.id,
				item.id,
				{ starred: true },
				new Date(Math.min(now.getTime(), item.createdAt.getTime() + 6 * HOUR))
			);
	}
	seedCostHistory(db, reader.id, now);

	const former = await createAccount(auth, {
		email: 'sam@hotaru.local',
		name: 'Sam Okafor',
		username: 'sam',
		password,
		role: 'user'
	});
	setAccountStatus(db, adminId, former.id, 'suspended');
}
