import { sql } from 'drizzle-orm';
import {
	type AnySQLiteColumn,
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
	uniqueIndex
} from 'drizzle-orm/sqlite-core';
import { users } from './auth-schema.ts';

export * from './auth-schema.ts';

// Shared tables (sources, items) hold what was fetched, once for all users.
// Everything a user owns or decides carries `user_id` (docs/architecture/conventions.md).

const now = sql`(unixepoch('subsec') * 1000)`;

const id = () =>
	text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID());

const timestamps = {
	createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.notNull()
		.default(now)
		.$onUpdate(() => new Date())
};

const userId = () =>
	text('user_id')
		.notNull()
		.references(() => users.id, { onDelete: 'cascade' });

/**
 * Settings of the whole instance, not of a user (for example, whether sign-up is open).
 * Everything a user can change lives in per-user tables.
 */
export const instanceSettings = sqliteTable('instance_settings', {
	key: text('key').primaryKey(),
	/** JSON-encoded value. */
	value: text('value', { mode: 'json' }).notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp' })
		.notNull()
		.default(sql`(unixepoch())`)
});

/** One row per user. Typed fields are added as features need them. */
export const userSettings = sqliteTable('user_settings', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	/** IANA time zone for dates and digests, e.g. "Europe/Berlin". Null: the browser's. */
	timeZone: text('time_zone'),
	/** Free-form preferences until they earn their own column. */
	preferences: text('preferences', { mode: 'json' })
		.$type<Record<string, unknown>>()
		.notNull()
		.default({}),
	...timestamps
});

/**
 * An account's own limits, set by an admin (SI-563). Null: the instance's default from
 * instance_settings `quotas`. Admins have no limits. docs/accounts.md#quotas
 */
export const userQuotas = sqliteTable('user_quotas', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	/** Sources the account may follow. */
	maxSources: integer('max_sources'),
	/** Megabytes of text kept only for this account. */
	maxStorageMb: integer('max_storage_mb'),
	/** The highest monthly AI budget the account may set, in US dollars. */
	maxAiBudgetUsd: real('max_ai_budget_usd'),
	...timestamps
});

/**
 * How a source is fetched (feeds/source-types.ts): a feed, a YouTube channel, a web page, a
 * repository's GitHub releases, a JSON API with a field mapping, or a user's links added by hand.
 */
export const SOURCE_TYPES = ['rss', 'youtube', 'web', 'github', 'api', 'link'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** ok: fetches work. failing: recent errors. dead: fails for long. hibernating: no posts for long (SI-522). */
export const SOURCE_STATUSES = ['ok', 'failing', 'dead', 'hibernating'] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

/**
 * Something Hotaru fetches: a feed, a YouTube channel, a web page. Shared: several users
 * following the same URL share one source, so it is fetched once.
 */
export const sources = sqliteTable(
	'sources',
	{
		id: id(),
		type: text('type', { enum: SOURCE_TYPES }).notNull(),
		/** What gets fetched: the feed URL, the channel's feed URL, the page URL… */
		url: text('url').notNull(),
		/** The title the source gives itself. Users can override it per subscription. */
		title: text('title'),
		/** The human-facing site (the feed's <link>). */
		siteUrl: text('site_url'),
		/** Type-specific settings: a JSON API's field mapping, GitHub pre-releases (SI-557). */
		config: text('config', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
		status: text('status', { enum: SOURCE_STATUSES }).notNull().default('ok'),
		lastFetchedAt: integer('last_fetched_at', { mode: 'timestamp_ms' }),
		nextFetchAt: integer('next_fetch_at', { mode: 'timestamp_ms' }),
		/** Current polling interval in seconds (SI-522). */
		fetchIntervalSeconds: integer('fetch_interval_seconds'),
		consecutiveFailures: integer('consecutive_failures').notNull().default(0),
		lastError: text('last_error'),
		/** Conditional GET (ETag / Last-Modified) to save bandwidth. */
		etag: text('etag'),
		lastModified: text('last_modified'),
		/** Publish date of the newest item seen. */
		lastItemAt: integer('last_item_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [
		uniqueIndex('sources_type_url_idx').on(t.type, t.url),
		index('sources_next_fetch_at_idx').on(t.nextFetchAt)
	]
);

/** A user following a source. Several users can share one source. */
export const subscriptions = sqliteTable(
	'subscriptions',
	{
		id: id(),
		userId: userId(),
		sourceId: text('source_id')
			.notNull()
			.references(() => sources.id, { onDelete: 'cascade' }),
		/** Overrides the source's title for this user. */
		title: text('title'),
		/** How much this source counts in ranking, 0.1–2 (SI-538). */
		weight: real('weight').notNull().default(1),
		/** Paused: not shown to this user. The source is still fetched if others follow it. */
		paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
		/** Items skip the AI gate, e.g. favorite podcasts whose feed text is a teaser (SI-539). */
		alwaysShow: integer('always_show', { mode: 'boolean' }).notNull().default(false),
		/** Load the full article for new items, for feeds that only send teasers (SI-568). */
		fullArticle: integer('full_article', { mode: 'boolean' }).notNull().default(false),
		/**
		 * "Notify me" (SI-583): with push limited to chosen sources, only these sources' new items
		 * send a push. docs/notifications.md
		 */
		notify: integer('notify', { mode: 'boolean' }).notNull().default(false),
		...timestamps
	},
	(t) => [
		uniqueIndex('subscriptions_user_source_idx').on(t.userId, t.sourceId),
		index('subscriptions_source_id_idx').on(t.sourceId)
	]
);

/** A user's labels for subscriptions, like Inoreader folders: a source can have several. */
export const tags = sqliteTable(
	'tags',
	{
		id: id(),
		userId: userId(),
		name: text('name').notNull(),
		...timestamps
	},
	(t) => [uniqueIndex('tags_user_name_idx').on(t.userId, t.name)]
);

export const subscriptionTags = sqliteTable(
	'subscription_tags',
	{
		subscriptionId: text('subscription_id')
			.notNull()
			.references(() => subscriptions.id, { onDelete: 'cascade' }),
		tagId: text('tag_id')
			.notNull()
			.references(() => tags.id, { onDelete: 'cascade' })
	},
	(t) => [
		primaryKey({ columns: [t.subscriptionId, t.tagId] }),
		index('subscription_tags_tag_id_idx').on(t.tagId)
	]
);

/** Media details: a podcast enclosure, a video's duration, a thumbnail. */
export interface ItemMedia {
	type?: string;
	url?: string;
	durationSeconds?: number;
	width?: number;
	height?: number;
}

/** What a YouTube item is (SI-526): a regular video, a Short, or a live stream (also upcoming or past). */
export const VIDEO_KINDS = ['video', 'short', 'live'] as const;
export type VideoKind = (typeof VIDEO_KINDS)[number];

/**
 * Where an item's `text` came from (SI-535): the page's article, the feed's own text (already
 * the full article, or what was left when the page failed), a video's transcript, or its
 * description when it has none.
 */
export const TEXT_SOURCES = ['article', 'feed', 'transcript', 'description'] as const;
export type TextSource = (typeof TEXT_SOURCES)[number];

/**
 * How an item joined its story (SI-540): the same canonical URL as an item already in it, or
 * jev's same-story check (its fallback, GPT-6 Luna, when jev failed).
 */
export const STORY_MATCHES = ['url', 'jev', 'fallback'] as const;
export type StoryMatch = (typeof STORY_MATCHES)[number];

/**
 * The same story, reported by several sources (SI-540). Shared like items: whether two items
 * report the same event doesn't depend on the user. Its items are its timeline, oldest first;
 * each user sees the story as one card. docs/dedupe.md
 */
export const stories = sqliteTable('stories', {
	id: id(),
	/** The title of the item that started the story. */
	title: text('title').notNull(),
	/** created_at: when the story started. updated_at: when an item last joined it. */
	...timestamps
});

/**
 * A story the user follows (SI-553): items that join it after `seen_at` are its updates, marked
 * new in the stream and on the story's page until the user looks at the story again.
 * docs/stories.md
 */
export const storyFollows = sqliteTable(
	'story_follows',
	{
		userId: userId(),
		storyId: text('story_id')
			.notNull()
			.references(() => stories.id, { onDelete: 'cascade' }),
		followedAt: integer('followed_at', { mode: 'timestamp_ms' }).notNull(),
		/** When the user last looked at the story's page. Set when they follow it, too. */
		seenAt: integer('seen_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.storyId] }),
		index('story_follows_user_followed_idx').on(t.userId, t.followedAt)
	]
);

/** One entry of a source. Shared by every user who follows the source. */
export const items = sqliteTable(
	'items',
	{
		id: id(),
		sourceId: text('source_id')
			.notNull()
			.references(() => sources.id, { onDelete: 'cascade' }),
		/** The feed's id for the entry (or the URL when it has none). Unique per source. */
		guid: text('guid').notNull(),
		/** Canonical URL, without tracking parameters. Used to find the same article elsewhere. */
		url: text('url'),
		title: text('title').notNull(),
		author: text('author'),
		/** Short text from the feed (description or summary). */
		excerpt: text('excerpt'),
		/** Full content (feed content or extracted article, SI-535). Pruned after the retention period. */
		content: text('content'),
		/** When `content` was removed by the retention policy (see retention.ts). */
		contentPrunedAt: integer('content_pruned_at', { mode: 'timestamp_ms' }),
		/** When `content` was replaced by the article extracted from the page (SI-568). */
		contentExtractedAt: integer('content_extracted_at', { mode: 'timestamp_ms' }),
		/** Why the last extraction failed, for the reader. Cleared by a successful one. */
		extractionError: text('extraction_error'),
		/**
		 * Clean plain text for the AI stages (SI-535): the article, the video's transcript, or the
		 * feed's text when nothing better was found. Pruned with `content`.
		 */
		text: text('text'),
		textSource: text('text_source', { enum: TEXT_SOURCES }),
		/** Words in `text`. Kept after pruning, for reading times. */
		wordCount: integer('word_count'),
		/** When the extract stage last ran for the item. */
		textExtractedAt: integer('text_extracted_at', { mode: 'timestamp_ms' }),
		imageUrl: text('image_url'),
		/**
		 * When a screenshot of the page went into the image cache (SI-543), for an item with no
		 * image of its own. Null: none. Cleared when cleanup deleted the file. docs/images.md
		 */
		screenshotAt: integer('screenshot_at', { mode: 'timestamp_ms' }),
		/** Failed screenshot attempts; the queue gives up after a few. */
		screenshotAttempts: integer('screenshot_attempts').notNull().default(0),
		/** When the last screenshot attempt failed. */
		screenshotFailedAt: integer('screenshot_failed_at', { mode: 'timestamp_ms' }),
		media: text('media', { mode: 'json' }).$type<ItemMedia[]>(),
		/** YouTube items only; null for everything else. Users can hide Shorts and live streams. */
		videoKind: text('video_kind', { enum: VIDEO_KINDS }),
		/** As stated by the source; the fetch time when it states none. */
		publishedAt: integer('published_at', { mode: 'timestamp_ms' }).notNull(),
		/** The source states no date, so `publishedAt` is when Hotaru found the item. */
		undated: integer('undated', { mode: 'boolean' }).notNull().default(false),
		/**
		 * The item's row in the full-text index (items_fts, SI-530). Set by a trigger on insert.
		 * Not the implicit rowid: VACUUM may renumber that, since `id` is text.
		 */
		searchRowid: integer('search_rowid'),
		/** The story the item belongs to (SI-540). Null: no other source reported it (yet). */
		storyId: text('story_id').references((): AnySQLiteColumn => stories.id, {
			onDelete: 'set null'
		}),
		/** How it joined the story. Null for the item that started it. */
		storyMatch: text('story_match', { enum: STORY_MATCHES }),
		/** jev's probability that it's the same story, 0–1. Null for a URL match. */
		storySame: real('story_same'),
		/**
		 * When the item joined its story (SI-553): what "new since you last looked" on a followed
		 * story compares. Not `published_at`, which feeds backdate. docs/stories.md
		 */
		storyJoinedAt: integer('story_joined_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [
		uniqueIndex('items_source_guid_idx').on(t.sourceId, t.guid),
		uniqueIndex('items_search_rowid_idx').on(t.searchRowid),
		index('items_source_published_idx').on(t.sourceId, t.publishedAt),
		index('items_url_idx').on(t.url),
		index('items_published_idx').on(t.publishedAt),
		index('items_story_idx')
			.on(t.storyId, t.publishedAt)
			.where(sql`${t.storyId} is not null`)
	]
);

/**
 * An item's AI summary (SI-536), in one language. Shared like the item: every user who reads
 * that language gets the same summary. `language` is what was asked for, a code such as `en`, or
 * `original` for the item's own language. docs/summaries.md
 */
export const itemSummaries = sqliteTable(
	'item_summaries',
	{
		itemId: text('item_id')
			.notNull()
			.references(() => items.id, { onDelete: 'cascade' }),
		language: text('language').notNull(),
		/** 1–3 sentences, for the card. */
		summary: text('summary').notNull(),
		/** A few more points, for the reader view. Empty for short items. */
		keyPoints: text('key_points', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** The item's own language, as the model saw it (ISO 639-1). Null when it didn't say. */
		originalLanguage: text('original_language'),
		/** The model that answered, which may be the fallback. */
		model: text('model').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [primaryKey({ columns: [t.itemId, t.language] })]
);

/**
 * A user's keyword (SI-537): what an item is about, and how much the user cares. The keywords
 * stage assigns them to items; the user weighs them from −100 (less of this) to +100 (more).
 * Not the tags on sources, which are folders: a keyword lives on without items, so a weight
 * the user set stays. docs/keywords.md
 */
/**
 * A broader topic over the user's keywords (SI-552), such as "Art" over "Painting" and
 * "Photography". The AI groups the keywords; a keyword is in one topic at most. docs/topics.md
 */
export const topics = sqliteTable(
	'topics',
	{
		id: id(),
		userId: userId(),
		name: text('name').notNull(),
		...timestamps
	},
	(t) => [uniqueIndex('topics_user_name_idx').on(t.userId, sql`lower(${t.name})`)]
);

export const keywords = sqliteTable(
	'keywords',
	{
		id: id(),
		userId: userId(),
		name: text('name').notNull(),
		/** The broader topic the AI put the keyword in (SI-552). Null: not grouped yet. */
		topicId: text('topic_id').references(() => topics.id, { onDelete: 'set null' }),
		/** Interest, −100 … +100, 0 neutral. Read when ranking, never baked into a stored score. */
		weight: integer('weight').notNull().default(0),
		/**
		 * Paused: not given to new items and its weight doesn't count. Items that have it keep it.
		 */
		paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
		...timestamps
	},
	(t) => [uniqueIndex('keywords_user_name_idx').on(t.userId, sql`lower(${t.name})`)]
);

/** The keywords of a user's item. Per user, like the keywords themselves. */
export const itemKeywords = sqliteTable(
	'item_keywords',
	{
		userId: userId(),
		itemId: text('item_id')
			.notNull()
			.references(() => items.id, { onDelete: 'cascade' }),
		keywordId: text('keyword_id')
			.notNull()
			.references(() => keywords.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [
		// One key lookup per stream row, for the card's keywords and the keyword filter.
		primaryKey({ columns: [t.userId, t.itemId, t.keywordId] }),
		// A keyword's items: counts on the Keywords page, merge and delete.
		index('item_keywords_keyword_idx').on(t.keywordId, t.itemId),
		index('item_keywords_item_idx').on(t.itemId)
	]
);

export const ITEM_LABELS = ['signal', 'facts', 'hype'] as const;
export type ItemLabel = (typeof ITEM_LABELS)[number];

/**
 * Why the user wants less of an item (SI-544), when they say: its topic, its source, or a
 * clickbait title. Optional on a downvote; the feedback loop (SI-546) learns from it.
 */
export const VOTE_REASONS = ['topic', 'source', 'clickbait'] as const;
export type VoteReason = (typeof VOTE_REASONS)[number];

/** The gate's verdict on a user's item (SI-539): shown in the stream, or filtered out. */
export const GATE_VERDICTS = ['passed', 'filtered'] as const;
export type GateVerdict = (typeof GATE_VERDICTS)[number];

/**
 * Why the gate decided as it did. worth: jev's (or the fallback's) worth against the user's
 * threshold. empty: too little text to judge, a code rule without a model call. always_show:
 * the source skips the gate.
 */
export const GATE_REASONS = ['worth', 'empty', 'always_show'] as const;
export type GateReason = (typeof GATE_REASONS)[number];

/**
 * A user's copy of an item: created for every subscriber when the item arrives, so the stream
 * is one index range per user (user_id, published_at) instead of a sort over all subscribed
 * sources. Holds the user's state; later also the per-user AI judgements (SI-539, SI-541).
 */
export const userItems = sqliteTable(
	'user_items',
	{
		userId: userId(),
		itemId: text('item_id')
			.notNull()
			.references(() => items.id, { onDelete: 'cascade' }),
		/** Copied from the item, so the stream index covers the sort. */
		publishedAt: integer('published_at', { mode: 'timestamp_ms' }).notNull(),
		readAt: integer('read_at', { mode: 'timestamp_ms' }),
		/**
		 * When the user first opened the item: in the reader, its own page or the original (SI-555).
		 * A real read, unlike `readAt`, which scrolling past, Mark all as read and rules set too.
		 * Stays when the item is marked unread again. docs/stats.md
		 */
		openedAt: integer('opened_at', { mode: 'timestamp_ms' }),
		starredAt: integer('starred_at', { mode: 'timestamp_ms' }),
		/** -1 less of this, 0 none, 1 more of this (SI-544). */
		vote: integer('vote').notNull().default(0),
		/** Only on a downvote: why, if the user said. */
		voteReason: text('vote_reason', { enum: VOTE_REASONS }),
		/** When the user last voted; null without a vote. For the feedback loop (SI-546). */
		votedAt: integer('voted_at', { mode: 'timestamp_ms' }),
		/**
		 * The user's own Signal / Facts / Hype labels (SI-545). A labeled item is the user's verdict
		 * on all three: a label set says yes, one left off says no. docs/labels.md
		 */
		labels: text('labels', { mode: 'json' }).$type<ItemLabel[]>().notNull().default([]),
		/** When the user last labeled the item; null without labels. For SI-545 and SI-546. */
		labeledAt: integer('labeled_at', { mode: 'timestamp_ms' }),
		/**
		 * The user split the item from its story (SI-540): it shows as its own card, and the
		 * story goes on without it.
		 */
		storySplit: integer('story_split', { mode: 'boolean' }).notNull().default(false),
		/** The gate's verdict (SI-539). Null: not judged yet, shown. docs/gate.md */
		gate: text('gate', { enum: GATE_VERDICTS }),
		gateReason: text('gate_reason', { enum: GATE_REASONS }),
		/** jev's probability that the item is worth the user's attention, 0–1. */
		worth: real('worth'),
		/** jev's Hype, Facts and Signal, 0–1 (the level divided by the top level), for SI-541. */
		hype: real('hype'),
		facts: real('facts'),
		signal: real('signal'),
		/** The model that judged the item, as resolved (`jev-latest` moves). */
		gateModel: text('gate_model'),
		gatedAt: integer('gated_at', { mode: 'timestamp_ms' }),
		/**
		 * The filter rule that mutes the item (SI-554): out of the stream and the AI pipeline, still
		 * in search. Null: not muted. docs/filters.md
		 */
		mutedBy: text('muted_by').references((): AnySQLiteColumn => filterRules.id, {
			onDelete: 'set null'
		}),
		mutedAt: integer('muted_at', { mode: 'timestamp_ms' }),
		/**
		 * When a push for the item was considered (SI-583), sent or not: each item notifies at most
		 * once, also when it runs through the pipeline again. docs/notifications.md
		 */
		notifiedAt: integer('notified_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.itemId] }),
		index('user_items_stream_idx').on(t.userId, t.publishedAt, t.itemId),
		// item_id breaks ties, so the Starred view pages without a sort (starred()).
		index('user_items_starred_idx').on(t.userId, t.starredAt, t.itemId),
		/** The user's votes, most recent first, for the feedback loop (SI-546). */
		index('user_items_voted_idx')
			.on(t.userId, t.votedAt)
			.where(sql`${t.votedAt} is not null`),
		/** The user's labeled items, most recent first: disagreements and the feedback loop. */
		index('user_items_labeled_idx')
			.on(t.userId, t.labeledAt)
			.where(sql`${t.labeledAt} is not null`),
		index('user_items_item_id_idx').on(t.itemId),
		/** Items that arrived since a time: the "new items" pill (SI-528). */
		index('user_items_arrived_idx').on(t.userId, t.createdAt),
		/** Items that arrived since a time, for every user: the pipeline's queue (SI-533). */
		index('user_items_created_idx').on(t.createdAt),
		/** A rule's muted items: its count, and taking them back when it goes (SI-554). */
		index('user_items_muted_idx')
			.on(t.mutedBy)
			.where(sql`${t.mutedBy} is not null`)
	]
);

/** Where a filter rule's text condition looks (SI-554). any: title, text and author. */
export const FILTER_FIELDS = ['any', 'title', 'content', 'author'] as const;
export type FilterField = (typeof FILTER_FIELDS)[number];

/** The kinds of YouTube video a filter rule can mute. */
export const FILTER_VIDEO_KINDS = ['short', 'live'] as const;
export type FilterVideoKind = (typeof FILTER_VIDEO_KINDS)[number];

/**
 * One condition of a filter rule. text: the words or phrase, as whole words, in any case; with
 * `negate`, an item without them ("everything from this channel except Rust"). source: an item of
 * that source. video: a YouTube Short or live stream.
 */
export type FilterCondition =
	| { type: 'text'; field: FilterField; value: string; negate?: boolean }
	| { type: 'source'; sourceId: string }
	| { type: 'video'; kind: FilterVideoKind };

/**
 * A user's filter rule (SI-554): an item that meets all its conditions is muted before the AI
 * pipeline sees it. A mute word is a rule with one text condition. docs/filters.md
 */
export const filterRules = sqliteTable(
	'filter_rules',
	{
		id: id(),
		userId: userId(),
		name: text('name').notNull(),
		/** All must hold. One to five. */
		conditions: text('conditions', { mode: 'json' }).$type<FilterCondition[]>().notNull(),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
		/** After this, the rule mutes nothing and its items come back. Null: never. */
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [
		index('filter_rules_user_idx').on(t.userId, t.createdAt),
		/** Rules that expire: the scheduler takes their items back (expireFilterRules()). */
		index('filter_rules_expires_idx')
			.on(t.expiresAt)
			.where(sql`${t.expiresAt} is not null`)
	]
);

/** What a rule can do to a new item it matches (docs/rules.md). */
export const RULE_ACTION_TYPES = ['read', 'star', 'raindrop', 'readwise', 'mymind'] as const;
export type RuleActionType = (typeof RULE_ACTION_TYPES)[number];

/**
 * One action of a rule. read: mark the item read. star: star it. raindrop: save it to the
 * user's Raindrop, into `collectionId` (default: the connection's default) with `tags`.
 * readwise: send it to Readwise Reader, into `location`. mymind: send it to MyMind, into the
 * space `spaceId`. Both with `tags` besides the connection's own, whatever the routing says.
 */
export type RuleAction =
	| { type: 'read' }
	| { type: 'star' }
	| { type: 'raindrop'; collectionId?: number; tags?: string[] }
	| { type: 'readwise'; location?: ReadwiseLocation; tags?: string[] }
	| { type: 'mymind'; spaceId?: string; tags?: string[] };

/**
 * A user's rule: when a new item meets all its conditions (the same as a filter rule's), its
 * actions run, such as "mark as read" or "save to Raindrop". Unlike a filter rule it mutes
 * nothing and its actions are never undone, so it runs on items as they arrive only.
 * docs/rules.md
 */
export const actionRules = sqliteTable(
	'action_rules',
	{
		id: id(),
		userId: userId(),
		name: text('name').notNull(),
		/** All must hold. One to five. */
		conditions: text('conditions', { mode: 'json' }).$type<FilterCondition[]>().notNull(),
		/** One to RULE_ACTION_TYPES.length, each type at most once. */
		actions: text('actions', { mode: 'json' }).$type<RuleAction[]>().notNull(),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
		/** Items the rule ran on since it was made. */
		appliedCount: integer('applied_count').notNull().default(0),
		lastAppliedAt: integer('last_applied_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [index('action_rules_user_idx').on(t.userId, t.createdAt)]
);

/**
 * read: reads only. cron: also starts work, such as fetching a source or a taste review.
 * subscribe: reads, finds feeds and follows them, for the browser extension (SI-570). write:
 * everything a token may do. The capability list in packages/sdk/src/capabilities.ts says what
 * each request needs and which scope includes which (SI-558).
 */
export const API_TOKEN_SCOPES = ['read', 'cron', 'subscribe', 'write'] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

/**
 * Personal API tokens for clients without a browser: CLI, TUI, Pi agents, cron (SI-523).
 * Only a hash is stored; the token is shown once when it is created (services/api-tokens.ts).
 */
export const apiTokens = sqliteTable(
	'api_tokens',
	{
		id: id(),
		userId: userId(),
		/** What the user calls it, e.g. "Laptop CLI". */
		name: text('name').notNull(),
		/** The token's first characters, so the user can tell tokens apart. */
		prefix: text('prefix').notNull(),
		/** SHA-256 of the whole token, hex. */
		hash: text('hash').notNull().unique(),
		/** read, cron, subscribe or write: see API_TOKEN_SCOPES. */
		scope: text('scope', { enum: API_TOKEN_SCOPES }).notNull().default('read'),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		/** Null: never expires. */
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [index('api_tokens_user_id_idx').on(t.userId)]
);

export const FEED_KINDS = ['starred'] as const;
export type FeedKind = (typeof FEED_KINDS)[number];

/**
 * Secret URLs of a user's own feeds, such as the starred items for n8n (SI-529). One per user and
 * kind; rotating replaces it, so the old URL stops working. Only a hash is stored, like API tokens.
 */
export const feedTokens = sqliteTable(
	'feed_tokens',
	{
		id: id(),
		userId: userId(),
		kind: text('kind', { enum: FEED_KINDS }).notNull(),
		/** The token's first characters, so the user can tell which URL is current. */
		prefix: text('prefix').notNull(),
		/** SHA-256 of the whole token, hex. */
		hash: text('hash').notNull().unique(),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [uniqueIndex('feed_tokens_user_kind_idx').on(t.userId, t.kind)]
);

/** Services an item can be saved to: Raindrop.io (SI-531), Readwise Reader and MyMind (SI-562). */
export const INTEGRATION_KINDS = ['raindrop', 'readwise', 'mymind'] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

/** The services Hotaru forwards items to on its own, by the user's routing (SI-562). */
export const FORWARD_KINDS = ['readwise', 'mymind'] as const;
export type ForwardKind = (typeof FORWARD_KINDS)[number];

/**
 * What sends an item on to Readwise Reader or MyMind by itself (SI-562): starring it, or saving it
 * to Raindrop.io (by hand or by a rule), as the n8n chain did.
 */
export const FORWARD_TRIGGERS = ['star', 'raindrop'] as const;
export type ForwardTrigger = (typeof FORWARD_TRIGGERS)[number];

/**
 * What an item is, for routing (SI-562): a long read (at least the user's minutes), a video, or
 * a quick read (everything else). From its type and the length of its text.
 */
export const ITEM_FORMATS = ['long', 'video', 'quick'] as const;
export type ItemFormat = (typeof ITEM_FORMATS)[number];

/** Where Readwise Reader puts a new document: Inbox, Later, Archive or Feed. */
export const READWISE_LOCATIONS = ['new', 'later', 'archive', 'feed'] as const;
export type ReadwiseLocation = (typeof READWISE_LOCATIONS)[number];

/** Settings of a user's connection to a service, such as where saves go by default. */
export interface IntegrationSettings {
	/** Raindrop: the collection a save goes to. -1 is Unsorted. */
	defaultCollectionId?: number;
	/** False: the save button saves at once, without asking for a collection and tags. */
	askOnSave?: boolean;
	/** Readwise, MyMind: what sends an item on by itself. Empty: only by hand and by rules. */
	sendOn?: ForwardTrigger[];
	/** Readwise, MyMind: the kinds of item sent on by itself. */
	formats?: ItemFormat[];
	/** Readwise, MyMind: a long read takes at least this many minutes. */
	longReadMinutes?: number;
	/** Readwise, MyMind: tags every item gets. */
	tags?: string[];
	/** Readwise: where new documents go. */
	location?: ReadwiseLocation;
	/** MyMind: the space items go into. Null: none. */
	spaceId?: string | null;
}

/**
 * A user's connection to a service Hotaru saves items to (SI-531). One per user and service.
 * The credentials are encrypted with a key derived from BETTER_AUTH_SECRET (crypto/secrets.ts).
 */
export const integrations = sqliteTable(
	'integrations',
	{
		id: id(),
		userId: userId(),
		kind: text('kind', { enum: INTEGRATION_KINDS }).notNull(),
		/** The encrypted token: "v1.<iv>.<tag>.<ciphertext>", base64url. Never the plain token. */
		credentials: text('credentials').notNull(),
		/** Who the token belongs to at the service, e.g. the Raindrop user's name. */
		account: text('account'),
		settings: text('settings', { mode: 'json' }).$type<IntegrationSettings>().notNull().default({}),
		/** The service rejected the token: the user has to connect again. */
		lastError: text('last_error'),
		...timestamps
	},
	(t) => [uniqueIndex('integrations_user_kind_idx').on(t.userId, t.kind)]
);

/** saving: sent, no answer yet. saved: the service has it. failed: see `error`, maybe retried. */
export const SAVE_STATUSES = ['saving', 'saved', 'failed'] as const;
export type SaveStatus = (typeof SAVE_STATUSES)[number];

/** Why a save was made, besides by hand: a rule, or the routing after a star or Raindrop save. */
export const SAVE_TRIGGERS = ['rule', ...FORWARD_TRIGGERS] as const;
export type SaveTrigger = (typeof SAVE_TRIGGERS)[number];

/**
 * An item a user saved to a service (SI-531): where it went, and whether it got there. Failed
 * saves with a passing cause (network, rate limit, server error) are retried by the scheduler.
 */
export const itemSaves = sqliteTable(
	'item_saves',
	{
		userId: userId(),
		itemId: text('item_id')
			.notNull()
			.references(() => items.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: INTEGRATION_KINDS }).notNull(),
		status: text('status', { enum: SAVE_STATUSES }).notNull(),
		/** The item's id at the service, once saved. Saving again updates it. */
		remoteId: text('remote_id'),
		/** Raindrop: the collection, -1 for Unsorted. */
		collectionId: integer('collection_id'),
		/** Readwise: the location (new, later…). MyMind: the space's id. Null: the default. */
		target: text('target'),
		/**
		 * Why it was sent (SI-562): by hand (null), a rule, or the routing after a star or a Raindrop
		 * save. Routed saves are checked against the routing when they go out.
		 */
		trigger: text('trigger', { enum: SAVE_TRIGGERS }),
		/** What the item was when it went out: long, video or quick. */
		format: text('format', { enum: ITEM_FORMATS }),
		tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default([]),
		error: text('error'),
		/** Tries of the current save, the user's first one included. */
		attempts: integer('attempts').notNull().default(0),
		/** When the scheduler tries a failed save again. Null: it doesn't. */
		nextAttemptAt: integer('next_attempt_at', { mode: 'timestamp_ms' }),
		savedAt: integer('saved_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.itemId, t.kind] }),
		index('item_saves_retry_idx').on(t.nextAttemptAt),
		index('item_saves_item_id_idx').on(t.itemId)
	]
);

// The AI item pipeline (SI-533): docs/pipeline.md. Its durable tasks live in durable.db; these
// tables mirror their progress in hotaru.db, so pages and the API can show it without
// opening the harness (ADR-0002: linked by ID, never joined).

/** queued: waiting for its durable task to start. running, done, failed: as said. */
export const PIPELINE_BATCH_STATUSES = ['queued', 'running', 'done', 'failed'] as const;
export type PipelineBatchStatus = (typeof PIPELINE_BATCH_STATUSES)[number];

/**
 * One run of the pipeline over up to `PIPELINE_BATCH_SIZE` items: one durable task in
 * durable.db. Shared machinery, like a source, so it has no user.
 */
export const pipelineBatches = sqliteTable(
	'pipeline_batches',
	{
		id: id(),
		/** The pi-durable task that runs the batch, once it exists. */
		taskId: integer('task_id'),
		status: text('status', { enum: PIPELINE_BATCH_STATUSES }).notNull().default('queued'),
		itemCount: integer('item_count').notNull(),
		/** The stage the task is in, while it runs. */
		stage: text('stage'),
		error: text('error'),
		startedAt: integer('started_at', { mode: 'timestamp_ms' }),
		finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [index('pipeline_batches_status_idx').on(t.status)]
);

/**
 * queued: waiting for a batch. running: in a batch. done: every stage ran or was skipped,
 * at least one ran. skipped: every stage was skipped (turned off, over budget, not
 * applicable). failed: a stage failed for the item.
 */
export const PIPELINE_STATUSES = ['queued', 'running', 'done', 'skipped', 'failed'] as const;
export type PipelineStatus = (typeof PIPELINE_STATUSES)[number];

/** A user's item on its way through the pipeline: one row per user and item. */
export const itemPipeline = sqliteTable(
	'item_pipeline',
	{
		userId: userId(),
		itemId: text('item_id')
			.notNull()
			.references(() => items.id, { onDelete: 'cascade' }),
		status: text('status', { enum: PIPELINE_STATUSES }).notNull().default('queued'),
		batchId: text('batch_id').references(() => pipelineBatches.id, { onDelete: 'set null' }),
		/** Runs so far: the first one and every re-run. */
		runs: integer('runs').notNull().default(1),
		/**
		 * Automatic re-runs after a failure since the item last started fresh (its first run or
		 * "Run again"). The pipeline stops retrying at PIPELINE_MAX_RETRIES. docs/pipeline.md
		 */
		retries: integer('retries').notNull().default(0),
		error: text('error'),
		startedAt: integer('started_at', { mode: 'timestamp_ms' }),
		finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.itemId] }),
		/** The feeder: queued rows that no batch has taken yet. */
		index('item_pipeline_queue_idx').on(t.status, t.batchId),
		/** The Executions view: a user's items, most recently changed first. */
		index('item_pipeline_user_updated_idx').on(t.userId, t.updatedAt),
		index('item_pipeline_batch_idx').on(t.batchId),
		index('item_pipeline_item_idx').on(t.itemId)
	]
);

export const PIPELINE_STEP_STATUSES = ['done', 'skipped', 'failed'] as const;
export type PipelineStepStatus = (typeof PIPELINE_STEP_STATUSES)[number];

/** Why a stage didn't run for an item. */
export const PIPELINE_SKIP_REASONS = [
	'disabled',
	'budget',
	'not_applicable',
	'upstream_failed',
	/** The user may not use AI: no admin, and no OpenRouter key of their own (SI-578). */
	'no_key'
] as const;
export type PipelineSkipReason = (typeof PIPELINE_SKIP_REASONS)[number];

/**
 * The outcome of one stage for a user's item. Written once per stage as an upsert, so a stage
 * that reruns after a crash overwrites its own row (conventions.md).
 */
export const itemPipelineSteps = sqliteTable(
	'item_pipeline_steps',
	{
		userId: userId(),
		itemId: text('item_id')
			.notNull()
			.references(() => items.id, { onDelete: 'cascade' }),
		stage: text('stage').notNull(),
		status: text('status', { enum: PIPELINE_STEP_STATUSES }).notNull(),
		reason: text('reason', { enum: PIPELINE_SKIP_REASONS }),
		error: text('error'),
		/** A short, human-readable note on the result, for the Executions view. */
		note: text('note'),
		finishedAt: integer('finished_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [primaryKey({ columns: [t.userId, t.itemId, t.stage] })]
);

// The cost ledger (SI-534): docs/costs.md.

/** model: a chat completion through OpenRouter. jev: a jev decision (SI-513). */
export const AI_CALL_KINDS = ['model', 'jev'] as const;
export type AiCallKind = (typeof AI_CALL_KINDS)[number];

/**
 * One paid AI call, and the user who pays for it. A call made for several users (an `item`
 * stage) has one row per user, each with an equal share of the tokens and the cost. Rows are
 * keyed by the provider's generation ID, so recording a call twice keeps one row.
 */
export const aiCalls = sqliteTable(
	'ai_calls',
	{
		/** OpenRouter's generation ID, which its usage dashboard shows too. */
		callId: text('call_id').notNull(),
		userId: userId(),
		/** The pipeline stage, or what else made the call (such as `chat`). */
		stage: text('stage').notNull(),
		itemId: text('item_id').references(() => items.id, { onDelete: 'set null' }),
		kind: text('kind', { enum: AI_CALL_KINDS }).notNull(),
		/** The model that answered, which may be a fallback. */
		model: text('model').notNull(),
		tokensIn: integer('tokens_in').notNull().default(0),
		tokensOut: integer('tokens_out').notNull().default(0),
		/** This user's share, in US dollars, from OpenRouter's `usage.cost`. */
		costUsd: real('cost_usd').notNull().default(0),
		/** Paid with the user's own OpenRouter key (SI-564), not the instance's. */
		ownKey: integer('own_key', { mode: 'boolean' }).notNull().default(false),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [
		primaryKey({ columns: [t.callId, t.userId] }),
		/** Spend this month, per stage and per model. */
		index('ai_calls_user_created_idx').on(t.userId, t.createdAt),
		index('ai_calls_item_idx').on(t.itemId)
	]
);

/**
 * A taste review (SI-546): what the feedback loop learned from the user's votes and labels in a
 * period, in a sentence or two, and the weight changes it made or proposed (taste_changes).
 * docs/feedback.md
 */
export const tasteReviews = sqliteTable(
	'taste_reviews',
	{
		id: id(),
		userId: userId(),
		/** The votes and labels reviewed: after `since`, up to `until`. */
		since: integer('since', { mode: 'timestamp_ms' }).notNull(),
		until: integer('until', { mode: 'timestamp_ms' }).notNull(),
		votes: integer('votes').notNull(),
		labels: integer('labels').notNull(),
		/** The AI's agreement with the labels of the period, 0–1. Null without any to compare. */
		agreement: real('agreement'),
		/** What changed and why, for people. */
		summary: text('summary').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [index('taste_reviews_user_idx').on(t.userId, t.until)]
);

export const TASTE_CHANGE_KINDS = ['keyword', 'source'] as const;
export type TasteChangeKind = (typeof TASTE_CHANGE_KINDS)[number];

/**
 * applied: the review changed the weight. proposed: a larger change, waiting for the user.
 * undone: the user took an applied change back. dismissed: the user turned a proposal down.
 */
export const TASTE_CHANGE_STATUSES = ['applied', 'proposed', 'undone', 'dismissed'] as const;
export type TasteChangeStatus = (typeof TASTE_CHANGE_STATUSES)[number];

/**
 * A weight change from feedback (SI-546): a keyword's weight (−100 … +100) or a source's
 * (subscription weight, 0.1–2). Logged, so it can be undone.
 */
export const tasteChanges = sqliteTable(
	'taste_changes',
	{
		id: id(),
		userId: userId(),
		reviewId: text('review_id')
			.notNull()
			.references(() => tasteReviews.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: TASTE_CHANGE_KINDS }).notNull(),
		/** The keyword's or the subscription's ID. */
		targetId: text('target_id').notNull(),
		/** Its name when the change was made, so the log reads well after a rename or delete. */
		name: text('name').notNull(),
		fromWeight: real('from_weight').notNull(),
		toWeight: real('to_weight').notNull(),
		/** The net votes behind it: up minus down. */
		votes: integer('votes').notNull(),
		status: text('status', { enum: TASTE_CHANGE_STATUSES }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
		/** When the user undid, applied or dismissed it. */
		decidedAt: integer('decided_at', { mode: 'timestamp_ms' })
	},
	(t) => [
		index('taste_changes_user_idx').on(t.userId, t.createdAt),
		index('taste_changes_review_idx').on(t.reviewId)
	]
);

/**
 * A user's agent chat (SI-547): the pi-durable conversation in durable.db that holds it, linked by
 * ID only (ADR-0002). One per user for now. docs/chat.md
 */
export const chatConversations = sqliteTable('chat_conversations', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	/** pi-durable's conversation ID: a number, from the storage's one sequence. */
	conversationId: integer('conversation_id').notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
});

/**
 * pending: a destructive change waits for the user to confirm it. applied: done. cancelled: the
 * user said no. undone: applied, then taken back. failed: it couldn't be applied on confirm.
 */
export const AGENT_ACTION_STATUSES = [
	'pending',
	'applied',
	'cancelled',
	'undone',
	'failed'
] as const;
export type AgentActionStatus = (typeof AGENT_ACTION_STATUSES)[number];

/**
 * A change the agent made to a user's settings, or wants to make (SI-549): every one is logged,
 * with what it takes to undo it. docs/agent-tools.md
 */
export const agentActions = sqliteTable(
	'agent_actions',
	{
		id: id(),
		userId: userId(),
		/** The tool call that asked for it: one action per call. */
		callId: text('call_id').notNull(),
		tool: text('tool').notNull(),
		args: text('args', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		/** What it does, for people: "Gemini: weight 0 → +25". */
		summary: text('summary').notNull(),
		status: text('status', { enum: AGENT_ACTION_STATUSES }).notNull(),
		/** How to take it back (agent/tools.ts); null for a change that can't be undone. */
		undo: text('undo', { mode: 'json' }).$type<Record<string, unknown> | null>(),
		/** Why confirming or undoing it failed. */
		error: text('error'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
		/** When it was confirmed, cancelled, or (without confirmation) applied. */
		decidedAt: integer('decided_at', { mode: 'timestamp_ms' }),
		undoneAt: integer('undone_at', { mode: 'timestamp_ms' })
	},
	(t) => [
		uniqueIndex('agent_actions_call_idx').on(t.userId, t.callId),
		index('agent_actions_user_created_idx').on(t.userId, t.createdAt)
	]
);

/** What a claim check found (SI-551). */
export const CLAIM_VERDICTS = ['supported', 'disputed', 'unverified'] as const;
export type ClaimVerdict = (typeof CLAIM_VERDICTS)[number];

/** One claim of a researched item, and the story's items that bear on it. */
export type ResearchClaim = {
	text: string;
	verdict: ClaimVerdict;
	/** Why, in a sentence. */
	note: string;
	/** Items of the story that support or dispute it: their IDs, titles and links. */
	sources: { itemId: string; title: string; url: string | null; sourceTitle: string }[];
};

/**
 * The research sub-agent's claim check of an item (SI-551): its main claims, each supported,
 * disputed or unverified by the other items of its story. Per reader: a check reads only the
 * feeds its reader follows, and moves only their rank (the Facts part, by `factsAdjustment`; the
 * AI's scores stay as they are). One per reader and story: their story's card shows it.
 * docs/research.md
 */
export const itemResearch = sqliteTable(
	'item_research',
	{
		userId: userId(),
		itemId: text('item_id')
			.notNull()
			.references(() => items.id, { onDelete: 'cascade' }),
		claims: text('claims', { mode: 'json' }).$type<ResearchClaim[]>().notNull(),
		/** One or two sentences: how well the item holds up. */
		summary: text('summary').notNull(),
		/** In Facts points (−0.6 to +0.3): more disputed claims, lower. */
		factsAdjustment: real('facts_adjustment').notNull().default(0),
		/** How many other items of the story it was checked against. */
		sourceCount: integer('source_count').notNull(),
		/** `auto` for a top-ranked item, `manual` when a reader asked. */
		trigger: text('trigger', { enum: ['auto', 'manual'] }).notNull(),
		model: text('model').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [primaryKey({ columns: [t.userId, t.itemId] })]
);

/**
 * A view the agent showed that the reader pinned (SI-548): its title and spec, which says what
 * to show (a card list by keyword and sort, a chart, …), not the items themselves. Opening it
 * shows today's items. Validated against agent/views.ts's schema on every read. docs/views.md
 */
export const savedViews = sqliteTable(
	'saved_views',
	{
		id: id(),
		userId: userId(),
		title: text('title').notNull(),
		spec: text('spec', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		...timestamps
	},
	(t) => [index('saved_views_user_created_idx').on(t.userId, t.createdAt)]
);

/** The kinds of check (SI-567): yes or no, a scale between two ends, or one of several options. */
export const CHECK_TYPES = ['yesno', 'scale', 'choice'] as const;
export type CheckType = (typeof CHECK_TYPES)[number];

/**
 * How a check's answer is colored on the card: `sides` for two ends neither of which is bad
 * (left ↔ right), `high_good` when a high value is good, `low_good` when it's bad (sponsored).
 * A choice check colors each option on its own.
 */
export const CHECK_COLORS = ['sides', 'high_good', 'low_good'] as const;
export type CheckColors = (typeof CHECK_COLORS)[number];

/**
 * A user's own check on items (SI-567), asked in the gate's jev call next to Hype, Facts and
 * Signal. Changing what it asks (type, question, ends, levels, options) drops its answers.
 * docs/checks.md
 */
export const checks = sqliteTable(
	'checks',
	{
		id: id(),
		userId: userId(),
		name: text('name').notNull(),
		/** A name from the icon set the app offers (apps/web/src/lib/checks/icons.ts). */
		icon: text('icon').notNull(),
		type: text('type', { enum: CHECK_TYPES }).notNull(),
		/** The question as the user wrote it: "Is this article politically left or right?" */
		question: text('question').notNull(),
		/** What 0 means: "No" for yes/no, the left end of a scale. Null for a choice. */
		low: text('low'),
		/** What 1 means: "Yes", the right end. Null for a choice. */
		high: text('high'),
		/** A scale's levels, 2–10. Null for the other types. */
		levels: integer('levels'),
		/** A choice's options, 2–8. Null for the other types. */
		options: text('options', { mode: 'json' }).$type<string[]>(),
		colors: text('colors', { enum: CHECK_COLORS }).notNull().default('sides'),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
		/** The order on the card and in the settings. */
		position: integer('position').notNull().default(0),
		...timestamps
	},
	(t) => [index('checks_user_position_idx').on(t.userId, t.position)]
);

/**
 * A check's answer for one user's item (SI-567). `applies` is the probability that the check
 * makes sense for the item at all (null for yes/no, which always does). `value` is 0–1: the
 * probability of yes, or the position on the scale; for a choice, the chosen option's
 * probability, with the option's index in `choice`.
 */
export const checkAnswers = sqliteTable(
	'check_answers',
	{
		userId: userId(),
		itemId: text('item_id')
			.notNull()
			.references(() => items.id, { onDelete: 'cascade' }),
		checkId: text('check_id')
			.notNull()
			.references(() => checks.id, { onDelete: 'cascade' }),
		applies: real('applies'),
		value: real('value').notNull(),
		choice: integer('choice'),
		/** The model that answered, as resolved (`jev-latest` moves). */
		model: text('model').notNull(),
		checkedAt: integer('checked_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [primaryKey({ columns: [t.userId, t.itemId, t.checkId] })]
);

/**
 * A user's own OpenRouter key (SI-564, "bring your own key"). When set, every paid call made for
 * the user goes out with it instead of the instance's OPENROUTER_API_KEY. Encrypted like an
 * integration's token (crypto/secrets.ts); the plain key never leaves the server. docs/costs.md
 */
export const userModelKeys = sqliteTable('user_model_keys', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	/** The encrypted key: "v1.<iv>.<tag>.<ciphertext>", base64url. Never the plain key. */
	credentials: text('credentials').notNull(),
	/** The key's last four characters, so the user can tell which key is set. */
	hint: text('hint').notNull(),
	/** OpenRouter refused the key on a call: the user has to set a new one. */
	lastError: text('last_error'),
	...timestamps
});

/**
 * An invite to register (SI-564): a single-use link an admin makes and passes on. Only a hash of
 * its code is stored. Works while registration is `invite` or `open`. docs/accounts.md#invites
 */
export const invites = sqliteTable(
	'invites',
	{
		id: id(),
		/** SHA-256 of the code, hex. */
		codeHash: text('code_hash').notNull().unique(),
		/** Only this address may use it, and it counts as confirmed. Null: anyone with the link. */
		email: text('email'),
		/** The admin who made it. */
		createdBy: text('created_by').references(() => users.id, { onDelete: 'cascade' }),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		usedAt: integer('used_at', { mode: 'timestamp_ms' }),
		/** The account made with it. */
		usedBy: text('used_by').references(() => users.id, { onDelete: 'set null' }),
		revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now)
	},
	(t) => [index('invites_created_at_idx').on(t.createdAt)]
);

/**
 * A device that gets push notifications (SI-583): a browser's Web Push subscription. One row per
 * endpoint; registering the same browser again (also for another account) takes the row over.
 * The endpoint and keys never leave the server. docs/notifications.md
 */
export const pushDevices = sqliteTable(
	'push_devices',
	{
		id: id(),
		userId: userId(),
		/** The push service's URL for this browser: a capability, secret like a token. */
		endpoint: text('endpoint').notNull().unique(),
		/** The browser's public key (P-256, base64url) and auth secret, to encrypt the payload. */
		p256dh: text('p256dh').notNull(),
		auth: text('auth').notNull(),
		/** What the user sees in the device list: "Safari on iPhone". */
		label: text('label').notNull(),
		/** The last push the push service accepted. Null: none yet. */
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [index('push_devices_user_idx').on(t.userId)]
);
