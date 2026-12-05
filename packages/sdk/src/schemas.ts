import { z } from 'zod';

/**
 * What an API token may do. `read` only reads. `cron` also starts work (fetch a source, run a
 * review). `subscribe` reads, finds feeds and follows them, and nothing else: for the browser
 * extension (SI-570). `write` may do anything a token may. Which scope includes which is
 * `scopeAllows` in capabilities.ts.
 */
export const API_TOKEN_SCOPES = ['read', 'cron', 'subscribe', 'write'] as const;
export const apiTokenScope = z.enum(API_TOKEN_SCOPES);
export type ApiTokenScope = z.infer<typeof apiTokenScope>;

/** GET /health: the server runs and the app database answers. */
export const healthResponse = z.object({
	status: z.enum(['ok', 'error']),
	/** When the core runtime started, ISO 8601. Missing when the server is not healthy. */
	startedAt: z.iso.datetime().optional()
});
export type HealthResponse = z.infer<typeof healthResponse>;

/** GET /api/v1/me: the user behind the session or API token. */
export const meResponse = z.object({
	user: z.object({
		id: z.string(),
		name: z.string(),
		email: z.string(),
		username: z.string().nullable(),
		role: z.enum(['user', 'admin'])
	}),
	auth: z.object({
		method: z.enum(['session', 'token']),
		scope: apiTokenScope.nullable()
	})
});
export type MeResponse = z.infer<typeof meResponse>;

// Accounts on a shared instance (SI-563): your data export, deleting your account, and the admin
// screen. Kept in step with packages/core/src/services/accounts.ts and quotas.ts.

const row = z.record(z.string(), z.unknown());

/** GET /api/v1/me/export: everything Hotaru keeps for you, without secrets. */
export const accountExportResponse = z.object({
	format: z.literal('hotaru-account'),
	version: z.literal(1),
	exportedAt: z.iso.datetime(),
	account: z.object({
		id: z.string(),
		name: z.string(),
		email: z.string(),
		username: z.string().nullable(),
		role: z.string(),
		createdAt: z.iso.datetime()
	}),
	sources: z.array(row),
	subscriptionTags: z.array(row),
	items: z.array(row),
	/** Every row you own, by table. Tokens and connections without their secrets. */
	tables: z.record(z.string(), z.array(row)),
	/** Your agent chat's messages. Empty when the chat isn't running on the server. */
	chat: z.array(row)
});
export type AccountExportResponse = z.infer<typeof accountExportResponse>;

/** DELETE /api/v1/me: your password, so a forgotten open browser can't delete the account. */
export const deleteAccountRequest = z.object({
	password: z.string().min(1, 'Enter your password.').max(1000)
});
export type DeleteAccountRequest = z.infer<typeof deleteAccountRequest>;

/** POST /api/v1/me/password: your current password and a new one (SI-579). */
export const changePasswordRequest = z.object({
	currentPassword: z.string().min(1, 'Enter your current password.').max(1000),
	newPassword: z.string().min(12, 'The new password needs at least 12 characters.').max(128)
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequest>;

/** The limits of an account (SI-563). */
export const quotas = z.object({
	/** Sources the account may follow. */
	maxSources: z.number().int().min(0).max(100_000),
	/** Megabytes of text kept only for the account. */
	maxStorageMb: z.number().int().min(0).max(100_000),
	/** The highest monthly AI budget the account may set, in US dollars. */
	maxAiBudgetUsd: z.number().min(0).max(1000)
});
export type Quotas = z.infer<typeof quotas>;

/** An account, for admins: who it is and what it uses. */
export const adminAccount = z.object({
	id: z.string(),
	name: z.string(),
	email: z.string(),
	username: z.string().nullable(),
	role: z.enum(['user', 'admin']),
	status: z.enum(['pending', 'active', 'suspended']),
	createdAt: z.iso.datetime(),
	/** About when it was last used in a browser. */
	lastSeenAt: z.iso.datetime().nullable(),
	sources: z.number().int(),
	storageBytes: z.number().int(),
	/** AI spend this calendar month (UTC), in US dollars. */
	aiSpentUsd: z.number(),
	/** The limits that apply. Null for an admin, who has none. */
	limits: quotas.nullable(),
	/** Its own limits, where an admin set them; null: the instance's default. */
	overrides: z.object({
		maxSources: z.number().nullable(),
		maxStorageMb: z.number().nullable(),
		maxAiBudgetUsd: z.number().nullable()
	}),
	/** Limits it's over now, after one was lowered. Nothing is removed; it can't add more. */
	over: z.array(z.enum(['sources', 'storage', 'aiBudget']))
});
export type AdminAccount = z.infer<typeof adminAccount>;

/** GET /api/v1/admin/accounts */
export const adminAccountsResponse = z.object({
	accounts: z.array(adminAccount),
	/** The limits of accounts without their own. */
	defaults: quotas
});
export type AdminAccountsResponse = z.infer<typeof adminAccountsResponse>;

/** PATCH /api/v1/admin/accounts/:id: suspend or reactivate it, or set its own limits. */
export const adminAccountPatchRequest = z
	.object({
		status: z.enum(['active', 'suspended']).optional(),
		/** Null clears a limit of its own: the default applies again. */
		limits: z
			.object({
				maxSources: quotas.shape.maxSources.nullable().optional(),
				maxStorageMb: quotas.shape.maxStorageMb.nullable().optional(),
				maxAiBudgetUsd: quotas.shape.maxAiBudgetUsd.nullable().optional()
			})
			.optional()
	})
	.refine((patch) => patch.status !== undefined || patch.limits !== undefined, {
		message: 'Send a status or limits.'
	});
export type AdminAccountPatchRequest = z.infer<typeof adminAccountPatchRequest>;

export const adminAccountResponse = z.object({ account: adminAccount });

/** PUT /api/v1/admin/quotas: the limits of accounts without their own. */
export const quotasRequest = quotas.partial();
export const quotasResponse = z.object({ defaults: quotas });

// Registration and invites (SI-564), for admins.
/** Who may register: nobody new, people with an invite, or anyone. */
export const registrationMode = z.enum(['off', 'invite', 'open']);
export type RegistrationMode = z.infer<typeof registrationMode>;

/** An invite to register. Its code is shown only when it's made. */
export const invite = z.object({
	id: z.string(),
	/** Only this address may use it. Null: anyone with the link. */
	email: z.string().nullable(),
	status: z.enum(['open', 'used', 'expired', 'revoked']),
	createdAt: z.iso.datetime(),
	expiresAt: z.iso.datetime(),
	usedAt: z.iso.datetime().nullable(),
	/** The name of the account made with it. */
	usedBy: z.string().nullable()
});
export type Invite = z.infer<typeof invite>;

/** GET and PUT /api/v1/admin/registration */
export const registrationResponse = z.object({
	mode: registrationMode,
	/** Newest first. */
	invites: z.array(invite),
	/** Whether emails reach people (Resend is set up), rather than the server log. */
	emailDelivers: z.boolean()
});
export type RegistrationResponse = z.infer<typeof registrationResponse>;

export const registrationRequest = z.object({ mode: registrationMode });

/**
 * POST /api/v1/admin/invites. With an email, only that address may use the invite, and its link is
 * emailed there when this instance sends email (SI-575).
 */
export const createInviteRequest = z.object({
	email: z.email('Enter a valid email.').max(254).nullable().optional()
});
export type CreateInviteRequest = z.infer<typeof createInviteRequest>;

export const createInviteResponse = z.object({
	invite,
	/** The link to pass on: /register?invite=…, shown this once. */
	url: z.string(),
	/** The link was emailed to the invite's address (SI-575). False: pass it on yourself. */
	emailed: z.boolean()
});
export type CreateInviteResponse = z.infer<typeof createInviteResponse>;

// Your own OpenRouter key (SI-564). The key itself never comes back.
/** GET and PUT /api/v1/me/model-key */
export const modelKeyResponse = z.object({
	/** Whether your AI calls go out with your own key. */
	set: z.boolean(),
	/** The key's last four characters. */
	hint: z.string().nullable(),
	updatedAt: z.iso.datetime().nullable(),
	/** OpenRouter refused the key on a call, or it can't be read any more. */
	error: z.string().nullable()
});
export type ModelKeyResponse = z.infer<typeof modelKeyResponse>;

export const modelKeyRequest = z.object({
	key: z.string().trim().min(1, 'Paste your OpenRouter API key.').max(500)
});
export type ModelKeyRequest = z.infer<typeof modelKeyRequest>;

/** POST /api/v1/opml and GET /api/v1/imports/:id: an OPML import and its first fetch. */
export const importJobResponse = z.object({
	id: z.string(),
	fileName: z.string().optional(),
	status: z.enum(['fetching', 'done']),
	startedAt: z.iso.datetime(),
	finishedAt: z.iso.datetime().optional(),
	feeds: z.number().int(),
	added: z.number().int(),
	skipped: z.number().int(),
	invalid: z.array(
		z.object({ title: z.string().optional(), url: z.string().optional(), reason: z.string() })
	),
	fetch: z.object({
		total: z.number().int(),
		done: z.number().int(),
		ok: z.number().int(),
		newItems: z.number().int(),
		failed: z.array(z.object({ title: z.string().optional(), url: z.string(), error: z.string() }))
	})
});
export type ImportJobResponse = z.infer<typeof importJobResponse>;

const sourceStatus = z.enum(['ok', 'failing', 'dead', 'hibernating']);

const cssSelector = z.string().max(300).optional();

/**
 * How to read a web page without a feed (SI-556). `list`: `item` selects each post, the fields
 * are selectors inside a post; one ending in `@attribute` reads the attribute (`time@datetime`).
 * Missing fields have defaults: the post's first link, its heading, its `<time>`. `page`: the
 * page is watched for changes; `content` selects the part to watch, else the main text.
 */
export const webRecipe = z.object({
	mode: z.enum(['list', 'page']),
	item: cssSelector,
	content: cssSelector,
	fields: z
		.object({
			title: cssSelector,
			url: cssSelector,
			date: cssSelector,
			summary: cssSelector,
			image: cssSelector,
			author: cssSelector
		})
		.optional()
});
export type WebRecipe = z.infer<typeof webRecipe>;

/** How a source is fetched: a feed, a YouTube channel, GitHub releases, a JSON API, your added links. */
const sourceType = z.enum(['rss', 'youtube', 'web', 'github', 'api', 'link']);

/** A user's subscription with its source's health and schedule. */
export const subscription = z.object({
	id: z.string(),
	sourceId: z.string(),
	type: sourceType,
	url: z.string(),
	siteUrl: z.string().nullable(),
	/** The user's name for it, else the feed's own title, else the URL. */
	title: z.string(),
	/** Your own name for it, if you gave one. */
	customTitle: z.string().nullable(),
	/** The feed's own title. Null until the first fetch. */
	sourceTitle: z.string().nullable(),
	paused: z.boolean(),
	/** How much the source counts in ranking, 0.1–2; 1 is neutral (SI-538). */
	weight: z.number(),
	alwaysShow: z.boolean(),
	/** Load the full article for new items, for feeds that only send teasers. */
	fullArticle: z.boolean(),
	/** "Notify me" (SI-583): its new items push when push is limited to chosen sources. */
	notify: z.boolean(),
	status: sourceStatus,
	tags: z.array(z.string()),
	lastItemAt: z.iso.datetime().nullable(),
	lastFetchedAt: z.iso.datetime().nullable(),
	/** Null: never fetched, due now. */
	nextFetchAt: z.iso.datetime().nullable(),
	fetchIntervalSeconds: z.number().int().nullable(),
	consecutiveFailures: z.number().int(),
	lastError: z.string().nullable(),
	/** A web page's recipe; null for other types. Missing from servers before SI-556. */
	recipe: webRecipe.nullable().optional(),
	/** Why a web page's recipe stopped finding posts, until a fetch works again. */
	recipeBroken: z.string().nullable().optional()
});
export type Subscription = z.infer<typeof subscription>;

/** GET /api/v1/subscriptions: the user's subscriptions with each source's health and schedule. */
export const subscriptionsResponse = z.object({ subscriptions: z.array(subscription) });
export type SubscriptionsResponse = z.infer<typeof subscriptionsResponse>;

/** POST /api/v1/sources/:id/refresh: the result of fetching a source now. */
export const refreshResponse = z.object({
	sourceId: z.string(),
	url: z.string(),
	outcome: z.enum(['updated', 'not_modified', 'failed']),
	newItems: z.number().int(),
	feedItems: z.number().int(),
	movedTo: z.string().optional(),
	error: z
		.object({
			kind: z.string(),
			message: z.string(),
			httpStatus: z.number().int().optional(),
			retryAfterMs: z.number().optional()
		})
		.optional(),
	durationMs: z.number()
});
export type RefreshResponse = z.infer<typeof refreshResponse>;

const saveStatus = z.enum(['saving', 'saved', 'failed']);

/** Why less of an item (SI-544): its topic, its source, or a clickbait title. */
export const VOTE_REASONS = ['topic', 'source', 'clickbait'] as const;
export const voteReason = z.enum(VOTE_REASONS);

/** Your own labels on an item (SI-545). */
export const ITEM_LABELS = ['signal', 'facts', 'hype'] as const;
export const itemLabel = z.enum(ITEM_LABELS);
export type ItemLabel = z.infer<typeof itemLabel>;
export type VoteReason = z.infer<typeof voteReason>;

/**
 * Why an item ranks where it does in the For you order (SI-542), in points. A point doubles an
 * item's standing; freshness takes one point per half-life of age. Each part is already weighed
 * with your factor; 0 when there's nothing to go on.
 */
export const rankBreakdown = z.object({
	total: z.number(),
	/** Your keywords' weights, in hundreds, within ±2. Paused keywords don't count. */
	keywords: z.number(),
	/** log2 of the source's weight: Much more +1, Much less −2. */
	source: z.number(),
	/** Each score from −1 (0) to +1 (100); Hype the other way round. */
	signal: z.number(),
	facts: z.number(),
	hype: z.number(),
	/** log2 of how many sources carry the story, within 2 (SI-540). 0 without a story. */
	story: z.number(),
	/** Minus the item's age in half-lives. */
	freshness: z.number()
});
export type RankBreakdown = z.infer<typeof rankBreakdown>;

/**
 * One answer to one of your checks (SI-567). `applies`: how likely the check fits the item, 0–1
 * (null for yes/no, which always fits); below CHECK_APPLIES_THRESHOLD, cards hide it. `value`:
 * 0–1, the probability of yes or the position between the scale's ends; for a choice, the chosen
 * option's probability, with its index in `choice`.
 */
export const checkAnswer = z.object({
	checkId: z.string(),
	applies: z.number().nullable(),
	value: z.number(),
	choice: z.number().int().nullable()
});
export type CheckAnswer = z.infer<typeof checkAnswer>;

/** A check shows on an item when it applies at least this likely. Kept in step with core. */
export const CHECK_APPLIES_THRESHOLD = 0.5;

/** One entry of the stream: the item, its source, and the user's state of it. */
export const streamItem = z.object({
	itemId: z.string(),
	title: z.string(),
	url: z.string().nullable(),
	author: z.string().nullable(),
	/** Plain text, at most about 300 characters. */
	excerpt: z.string().nullable(),
	imageUrl: z.string().nullable(),
	/**
	 * No image of its own, but a screenshot of its page stands in (SI-543): `/images/<itemId>`
	 * serves it like an image.
	 */
	screenshot: z.boolean(),
	media: z
		.array(
			z.object({
				type: z.string().optional(),
				url: z.string().optional(),
				durationSeconds: z.number().optional(),
				width: z.number().optional(),
				height: z.number().optional()
			})
		)
		.nullable(),
	publishedAt: z.iso.datetime(),
	/** The source gives no date; `publishedAt` is when Hotaru found the item. */
	undated: z.boolean(),
	/** YouTube items: a regular video, a Short, or a live stream. Null for everything else. */
	videoKind: z.enum(['video', 'short', 'live']).nullable(),
	/** Words of the item's extracted text, for the reading time. Null until the pipeline ran. */
	wordCount: z.number().int().nullable(),
	sourceId: z.string(),
	sourceSiteUrl: z.string().nullable(),
	sourceTitle: z.string(),
	sourceType: sourceType,
	/** How much you weigh the source in ranking, 0.1–2; 1 is neutral (SI-538). */
	sourceWeight: z.number(),
	readAt: z.iso.datetime().nullable(),
	starredAt: z.iso.datetime().nullable(),
	/** 1 more of this, -1 less of this, 0 no vote (SI-544). */
	vote: z.number().int(),
	/** Only on a downvote, if you said why. */
	voteReason: voteReason.nullable(),
	/**
	 * Your own labels (SI-545): what you say the item is. A labeled item is your verdict on all
	 * three; a label left off says no.
	 */
	labels: z.array(itemLabel),
	/** When you last labeled it; null without labels. */
	labeledAt: z.iso.datetime().nullable(),
	/** Whether you saved it to Raindrop: on its way, there, or failed. Null: never saved. */
	raindropStatus: saveStatus.nullable(),
	/** Whether it went to Readwise Reader (SI-562): on its way, there, or failed. Null: never. */
	readwiseStatus: saveStatus.nullable(),
	/** Whether it went to MyMind (SI-562): on its way, there, or failed. Null: never. */
	mymindStatus: saveStatus.nullable(),
	/** The gate's verdict (SI-539): shown, or filtered out of the stream. Null: not judged yet. */
	gate: z.enum(['passed', 'filtered']).nullable(),
	/**
	 * Why: `worth` against your threshold, `empty` (too little text to judge), or `always_show`
	 * (the source skips the gate).
	 */
	gateReason: z.enum(['worth', 'empty', 'always_show']).nullable(),
	/** How likely the item is worth your attention, 0–1, when a model judged it. */
	worth: z.number().nullable(),
	/**
	 * The gate's scores (SI-541), 0–1. Signal: you can act on it, it's valuable. Facts: its claims
	 * are checkable. Hype: overhyped, marketing. Null when nothing was scored (no text to judge).
	 */
	signal: z.number().nullable(),
	facts: z.number().nullable(),
	hype: z.number().nullable(),
	/** The source is marked "always show": its items are never filtered out. */
	alwaysShow: z.boolean(),
	/**
	 * The AI summary (SI-536): 1–3 sentences, in your summary language when there is one. Null:
	 * not summarized (filtered out, too little text, a video without a transcript, or not yet).
	 */
	summary: z.string().nullable(),
	/** The item's keywords (SI-537), most wanted first. Empty until the keywords stage ran. */
	keywords: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			/** Your interest, −100 … +100. */
			weight: z.number().int(),
			paused: z.boolean()
		})
	),
	/**
	 * How many sources you follow carry the item's story (SI-540), its own included: 1 for an item
	 * in no story. The stream shows a story once, as its earliest item.
	 */
	storySize: z.number().int(),
	/** The story's other items you can see, oldest first: "also covered by". */
	alsoCoveredBy: z.array(
		z.object({
			itemId: z.string(),
			title: z.string(),
			url: z.string().nullable(),
			sourceTitle: z.string(),
			publishedAt: z.iso.datetime()
		})
	),
	/** You split the item from its story: it shows as its own card. */
	storySplit: z.boolean(),
	/**
	 * The item's story (SI-553), for GET /api/v1/stories/:id: null in no story, or split from it.
	 * Null from servers before SI-553.
	 */
	storyId: z.string().nullable().default(null),
	/** You follow the item's story (SI-553). */
	storyFollowed: z.boolean().default(false),
	/** Of a story you follow: its items that joined since you last looked at it. */
	storyNew: z.number().int().default(0),
	/**
	 * The claim check of the item or its story (SI-551), as counts: GET /api/v1/items/:id has the
	 * claims. Null: not checked. Optional for servers before SI-551.
	 */
	research: z
		.object({
			supported: z.number().int(),
			disputed: z.number().int(),
			unverified: z.number().int()
		})
		.nullable()
		.optional(),
	/**
	 * The filter rule that mutes the item (SI-554): only search shows muted items. Null: not
	 * muted. Optional for servers before SI-554.
	 */
	mutedBy: z.string().nullable().optional(),
	/** That rule's name, for "Muted by …". */
	mutedByName: z.string().nullable().optional(),
	/**
	 * The answers to your own checks that are turned on (SI-567), in their order: GET
	 * /api/v1/checks says what each asks. Optional for servers before SI-567.
	 */
	checks: z.array(checkAnswer).optional(),
	/** Only in the For you order (SI-542): why the item is where it is. */
	rank: rankBreakdown.optional()
});
export type StreamItem = z.infer<typeof streamItem>;

/** GET /api/v1/stream: a page of the stream, newest first. */
export const streamResponse = z.object({
	items: z.array(streamItem),
	/** Pass as `cursor` to get the next page. Null: this was the last page. */
	nextCursor: z.string().nullable(),
	unreadCount: z.number().int(),
	/** Only with `starred=true`: how many items are starred. */
	starredCount: z.number().int().optional(),
	/** Only with `filtered=true`: how many items the gate filtered out. */
	filteredCount: z.number().int().optional()
});
export type StreamResponse = z.infer<typeof streamResponse>;

/**
 * The research sub-agent's claim check (SI-551): the item's main claims, each supported, disputed
 * or unverified by the other items of its story, with those items. docs/research.md
 */
export const claimCheck = z.object({
	/** The item the check ran on: this one, or another of its story. */
	itemId: z.string(),
	summary: z.string(),
	claims: z.array(
		z.object({
			text: z.string(),
			verdict: z.enum(['supported', 'disputed', 'unverified']),
			note: z.string(),
			/** The story's items that bear on it, of those in your stream. */
			sources: z.array(
				z.object({
					itemId: z.string(),
					title: z.string(),
					url: z.string().nullable(),
					sourceTitle: z.string()
				})
			)
		})
	),
	/** How many other items of the story it was checked against. */
	sourceCount: z.number().int(),
	/** `auto`: a top item of the day. `manual`: a reader asked. */
	trigger: z.enum(['auto', 'manual']),
	model: z.string(),
	createdAt: z.iso.datetime()
});
export type ClaimCheck = z.infer<typeof claimCheck>;

/** GET /api/v1/items/:id: one item with its full content (sanitized HTML). */
export const itemResponse = streamItem.extend({
	/** Null: the feed had no content, or it was pruned after 90 days (contentPrunedAt). */
	content: z.string().nullable(),
	contentPrunedAt: z.iso.datetime().nullable(),
	/** Set when `content` is the full article from the page, not the feed's text (SI-568). */
	contentExtractedAt: z.iso.datetime().nullable(),
	/** Why loading the full article failed last time. */
	extractionError: z.string().nullable(),
	/** A video with a transcript: GET /api/v1/items/:id/transcript has it (SI-535). */
	hasTranscript: z.boolean(),
	/** More points from the AI summary (SI-536), for the reader view. Empty without one. */
	keyPoints: z.array(z.string()),
	/** The language the summary is written in: a code such as `en`, or `original`. */
	summaryLanguage: z.string().nullable(),
	/** The item's own language, as the model saw it (ISO 639-1). */
	originalLanguage: z.string().nullable(),
	/** The claim check of the item or its story (SI-551). Null: not checked. Optional before SI-551. */
	claimCheck: claimCheck.nullable().optional()
});
export type ItemResponse = z.infer<typeof itemResponse>;

/** GET /api/v1/items/:id/transcript: a video's transcript, plain text. */
export const transcriptResponse = z.object({
	transcript: z.string(),
	/** Words in the transcript. */
	wordCount: z.number().int().nullable()
});
export type TranscriptResponse = z.infer<typeof transcriptResponse>;

/** GET /api/v1/stream/new: how many items arrived since a time. */
export const newItemsResponse = z.object({ count: z.number().int() });

/** POST /api/v1/items/read and /api/v1/stream/read: how many items changed. */
export const updatedResponse = z.object({ updated: z.number().int() });

/**
 * PATCH /api/v1/items/:id. `vote`: 1 more of this, -1 less of this, 0 takes it back (SI-544).
 * `voteReason` says why less of this, with the downvote or after it; other votes drop it.
 * `storySplit`: true splits the item from its story, false puts it back (SI-540).
 * `labels`: your Signal / Facts / Hype labels, replacing the ones you had; [] takes them back
 * (SI-545).
 */
export const itemPatchRequest = z
	.object({
		read: z.boolean().optional(),
		/** You opened the item (reader or original): a real read, for the stats (SI-555). */
		opened: z.literal(true).optional(),
		starred: z.boolean().optional(),
		vote: z.union([z.literal(-1), z.literal(0), z.literal(1)]).optional(),
		voteReason: voteReason.nullable().optional(),
		storySplit: z.boolean().optional(),
		labels: z.array(itemLabel).max(3).optional()
	})
	.refine((patch) => Object.values(patch).some((value) => value !== undefined), {
		message: 'Send read, opened, starred, vote, voteReason, storySplit or labels.'
	})
	.refine((patch) => !patch.voteReason || patch.vote === undefined || patch.vote === -1, {
		message: 'A reason goes with a downvote (vote -1) only.',
		path: ['voteReason']
	});
export type ItemPatchRequest = z.infer<typeof itemPatchRequest>;

/** POST /api/v1/items/read: mark up to 500 items read (or unread with read: false). */
export const markItemsReadRequest = z.object({
	itemIds: z.array(z.string().min(1).max(64)).min(1).max(500),
	read: z.boolean().default(true)
});

/**
 * POST /api/v1/stream/read: mark everything up to and including a stream position read. With
 * `arrivedBy`, only items that arrived by then (when the page loaded), so items behind the
 * "new items" pill stay unread even when their feed backdates them.
 */
export const markAllReadRequest = z.object({
	/** Omit to mark every unread item, e.g. in a stream sorted by a score, which has no newest. */
	upTo: z.string().min(3).max(100).optional(),
	arrivedBy: z.iso.datetime().optional(),
	/** Only items of the sources with this tag (its id): the filtered stream. */
	tag: z.string().min(1).max(64).optional(),
	/** Only items with this keyword (its id). */
	keyword: z.string().min(1).max(64).optional(),
	/** Only items with a keyword in this topic (its id, SI-552). */
	topic: z.string().min(1).max(64).optional(),
	/** Only items with scores in these bounds (0–1), as the filtered stream shows them. */
	minSignal: z.number().min(0).max(1).optional(),
	minFacts: z.number().min(0).max(1).optional(),
	maxHype: z.number().min(0).max(1).optional(),
	/** Only items whose answer to this check (its id) is in the bounds below (SI-567). */
	check: z.string().min(1).max(64).optional(),
	checkMin: z.number().min(0).max(1).optional(),
	checkMax: z.number().min(0).max(1).optional(),
	/** A choice check's option, by index. */
	checkChoice: z.number().int().min(0).max(7).optional()
});

/**
 * The stream's orders: newest first; for you, by your ranking (SI-542); most Signal, most Facts,
 * or least Hype first (SI-541).
 */
export const streamSort = z.enum([
	'newest',
	'foryou',
	'signal',
	'facts',
	'hype',
	/** By the answer to the check in `check` (SI-567), highest or lowest first. */
	'check_high',
	'check_low'
]);
export type StreamSort = z.infer<typeof streamSort>;

/**
 * Bounds on the gate's scores (SI-541), 0–1. Items without scores are left out by any bound.
 * They apply to the stream, its unread count, the new-items count and "mark all as read".
 */
export interface ScoreFilter {
	minSignal?: number;
	minFacts?: number;
	maxHype?: number;
	/**
	 * One of your checks (SI-567), by id: to sort by (`check_high`, `check_low`), and with
	 * `checkMin`, `checkMax` (0–1) or `checkChoice` (a choice's option), to keep only items whose
	 * answer is in those bounds and where the check applies.
	 */
	check?: string;
	checkMin?: number;
	checkMax?: number;
	checkChoice?: number;
}

/** POST /api/v1/sources/discover: the address of a site or feed. */
export const discoverRequest = z.object({
	url: z.string().trim().min(1, 'Enter the address of a site or feed.').max(2048)
});

/** POST /api/v1/sources/discover: the feeds at that address, already-followed ones marked. */
export const discoverResponse = z.object({
	feeds: z.array(
		z.object({
			/** Pass to subscribe(). */
			url: z.string(),
			type: sourceType,
			/** The feed's format, or `github` for a repository's releases. */
			format: z.enum(['rss', 'atom', 'rdf', 'json', 'github', 'api']),
			title: z.string().optional(),
			siteUrl: z.string().optional(),
			itemCount: z.number().int(),
			newestItemAt: z.iso.datetime().optional(),
			/** The user's subscription, if they follow this feed already. */
			subscriptionId: z.string().nullable()
		})
	)
});
export type DiscoverResponse = z.infer<typeof discoverResponse>;

const tagList = z.array(z.string().max(200)).max(100);

const jsonPath = z.string().max(300).optional();

/**
 * Where a JSON API's items are and which field is which, in JSONPath (`$.data.posts`, `$.title`,
 * `$['odd key']`, `[0]`, `[*]`). `items` is read from the whole answer, the fields from each
 * item. A title or a url is needed.
 */
export const apiMapping = z.object({
	/** The list of items. Missing or `$`: the answer itself is the list. */
	items: jsonPath,
	fields: z.object({
		id: jsonPath,
		title: jsonPath,
		url: jsonPath,
		content: jsonPath,
		summary: jsonPath,
		date: jsonPath,
		author: jsonPath,
		image: jsonPath
	})
});
export type ApiMapping = z.infer<typeof apiMapping>;

/** POST /api/v1/subscriptions: follow a feed by its address. */
export const subscribeRequest = z.object({
	/** The feed's address; a GitHub repository; with `mapping`, a JSON API's address. */
	url: z.string().trim().min(1, 'Send the feed’s url.').max(2048),
	/** `github`: `url` is a repository, also as `owner/repo`; its releases are followed. */
	type: z.literal('github').optional(),
	/** Makes it a JSON API source with this field mapping. */
	mapping: apiMapping.optional(),
	/** Makes it a web page source read with this recipe; `url` is the page. */
	recipe: webRecipe.optional(),
	/** Your name for it. Missing or empty: the feed's own title. */
	title: z.string().max(300).optional(),
	tags: tagList.optional()
});
export type SubscribeRequest = z.input<typeof subscribeRequest>;

/** POST /api/v1/subscriptions: the subscription, and the first fetch when the source was new. */
export const subscribeResponse = z.object({
	subscription,
	/** False: you already followed it, and nothing changed. */
	created: z.boolean(),
	refresh: refreshResponse.optional()
});
export type SubscribeResponse = z.infer<typeof subscribeResponse>;

/**
 * POST /api/v1/sources/preview: a JSON API's address and a field mapping to try, or a web page's
 * address and a recipe.
 */
export const sourcePreviewRequest = z
	.object({
		url: z.string().trim().min(1, 'Enter the address.').max(2048),
		mapping: apiMapping.optional(),
		recipe: webRecipe.optional()
	})
	.refine((input) => !!input.mapping !== !!input.recipe, {
		message: 'Send a mapping or a recipe.'
	});
export type SourcePreviewRequest = z.input<typeof sourcePreviewRequest>;

/** POST /api/v1/sources/preview: what following the API or page would bring. */
export const sourcePreviewResponse = z.object({
	/** The source's address, as subscribe() makes it. */
	url: z.string(),
	/** A web page's title. */
	title: z.string().nullable().optional(),
	/** A watched web page: the beginning of the text that is watched. */
	text: z.string().nullable().optional(),
	itemCount: z.number().int(),
	/** The first five items. */
	items: z.array(
		z.object({
			title: z.string(),
			url: z.string().nullable(),
			publishedAt: z.iso.datetime(),
			excerpt: z.string().nullable()
		})
	),
	/** Your subscription, if you follow this API with this mapping, or this page, already. */
	subscriptionId: z.string().nullable()
});
export type SourcePreviewResponse = z.infer<typeof sourcePreviewResponse>;

/** POST /api/v1/sources/recipe: the web page to make a recipe for. */
export const suggestRecipeRequest = z.object({
	url: z.string().trim().min(1, 'Enter the page’s address.').max(2048)
});

/** POST /api/v1/sources/recipe: the recipe an AI model proposed, and what it finds now. */
export const suggestRecipeResponse = z.object({
	recipe: webRecipe,
	preview: sourcePreviewResponse,
	/** Set when no list of posts was found, and the page is watched for changes instead. */
	note: z.string().nullable(),
	costUsd: z.number(),
	model: z.string().nullable()
});
export type SuggestRecipeResponse = z.infer<typeof suggestRecipeResponse>;

/** PUT /api/v1/subscriptions/:id/recipe: a new recipe for a web page you follow. */
export const setRecipeRequest = z.object({ recipe: webRecipe });

/** PUT /api/v1/subscriptions/:id/recipe: the subscription, and the fetch with the new recipe. */
export const setRecipeResponse = z.object({ subscription, refresh: refreshResponse });
export type SetRecipeResponse = z.infer<typeof setRecipeResponse>;

/** POST /api/v1/items: a link to add to your stream by hand. */
export const addLinkRequest = z.object({
	url: z.string().trim().min(1, 'Enter the link’s address.').max(2048)
});

/** POST /api/v1/items: the item the link became. */
export const addLinkResponse = z.object({
	itemId: z.string(),
	title: z.string(),
	/** False: you added it before; nothing changed. */
	created: z.boolean()
});
export type AddLinkResponse = z.infer<typeof addLinkResponse>;

/** PATCH /api/v1/subscriptions/:id: change what you send, keep the rest. */
export const subscriptionPatchRequest = z
	.object({
		/** Null or empty: the feed's own title again. */
		title: z.string().max(300).nullable().optional(),
		paused: z.boolean().optional(),
		/** Replaces all tags. */
		tags: tagList.optional(),
		/** Load the full article for new items. */
		fullArticle: z.boolean().optional(),
		/** Its items skip the AI gate and are never filtered out. */
		alwaysShow: z.boolean().optional(),
		/** "Notify me": its new items push when push is limited to chosen sources (SI-583). */
		notify: z.boolean().optional(),
		/** How much it counts in ranking, 0.1–2; 1 is neutral (SI-538). */
		weight: z.number().min(0.1).max(2).optional()
	})
	.refine((p) => Object.values(p).some((value) => value !== undefined), {
		message: 'Send title, paused, tags, fullArticle, alwaysShow, notify or weight.'
	});
export type SubscriptionPatchRequest = z.infer<typeof subscriptionPatchRequest>;

/** PATCH /api/v1/subscriptions/:id */
export const subscriptionResponse = z.object({ subscription });

/** A piece of highlighted text: `match` pieces are what the search found. */
const textPart = z.object({ text: z.string(), match: z.boolean() });

/** One search result: a stream entry with its title and a snippet of its text highlighted. */
export const searchResult = streamItem.extend({
	titleParts: z.array(textPart),
	/** Words around the hits in the text. Empty when the item has no text. */
	snippet: z.array(textPart)
});
export type SearchResult = z.infer<typeof searchResult>;

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

/**
 * GET /api/v1/search query parameters. `q`: words, "exact phrases", -excluded words, word*
 * prefixes, and title: author: source: body: to search one field. The last word is matched as
 * a prefix. `from` (inclusive) and `to` (exclusive) limit the publish date.
 */
export const searchQuery = z.object({
	q: z.string().trim().min(1, 'Send something to search for (q).').max(500),
	source: z.string().max(64).optional(),
	type: z.enum(['article', 'video']).optional(),
	from: z.iso.datetime({ offset: true }).optional(),
	to: z.iso.datetime({ offset: true }).optional(),
	starred: flag.optional(),
	read: flag.optional(),
	sort: z.enum(['relevance', 'newest']).default('relevance'),
	limit: z.coerce.number().int().min(1).max(100).default(30),
	offset: z.coerce.number().int().min(0).max(10_000).default(0)
});
export type SearchQuery = z.input<typeof searchQuery>;

/** GET /api/v1/search: a page of matching items. */
export const searchResponse = z.object({
	results: z.array(searchResult),
	/** Pass as `offset` for the next page. Null: this was the last page. */
	nextOffset: z.number().int().nullable()
});
export type SearchResponse = z.infer<typeof searchResponse>;

/** GET /api/v1/integrations/raindrop: your Raindrop connection (the token is never sent back). */
export const raindropConnectionResponse = z.object({
	connected: z.boolean(),
	/** The Raindrop account the token belongs to. */
	account: z.string().nullable().optional(),
	/** Where a save goes when you don't pick a collection. -1 is Unsorted. */
	defaultCollectionId: z.number().int().optional(),
	/** False: the save button saves at once, without asking for a collection and tags. */
	askOnSave: z.boolean().optional(),
	/** Raindrop rejected the token (or it can't be read): connect again. */
	lastError: z.string().nullable().optional(),
	connectedAt: z.iso.datetime().optional()
});
export type RaindropConnectionResponse = z.infer<typeof raindropConnectionResponse>;

/** PUT /api/v1/integrations/raindrop: connect with a token from Raindrop's app settings. */
export const raindropConnectRequest = z.object({
	token: z.string().trim().min(1, 'Paste the Raindrop token.').max(500)
});

/** PATCH /api/v1/integrations/raindrop */
export const raindropSettingsRequest = z
	.object({
		defaultCollectionId: z.number().int().optional(),
		askOnSave: z.boolean().optional()
	})
	.refine((p) => p.defaultCollectionId !== undefined || p.askOnSave !== undefined, {
		message: 'Send defaultCollectionId, askOnSave or both.'
	});
export type RaindropSettingsRequest = z.infer<typeof raindropSettingsRequest>;

/** GET /api/v1/integrations/raindrop/choices: the collections and tags to save with. */
export const raindropChoicesResponse = z.object({
	/** Unsorted (-1) first, then root collections, then nested ones (with their parent). */
	collections: z.array(
		z.object({
			id: z.number().int(),
			title: z.string(),
			parentId: z.number().int().nullable(),
			count: z.number().int()
		})
	),
	/** Your Raindrop tags, most used first. */
	tags: z.array(z.object({ name: z.string(), count: z.number().int() }))
});
export type RaindropChoicesResponse = z.infer<typeof raindropChoicesResponse>;

/** POST /api/v1/items/:id/raindrop: save an item. Unsent collection: your default one. */
export const raindropSaveRequest = z.object({
	collectionId: z.number().int().optional(),
	tags: z.array(z.string().max(100)).max(30).optional()
});
export type RaindropSaveRequest = z.infer<typeof raindropSaveRequest>;

/** Where an item was saved to Raindrop, and whether it got there. */
export const raindropSave = z.object({
	status: saveStatus,
	collectionId: z.number().int().nullable(),
	tags: z.array(z.string()),
	/** The bookmark's id at Raindrop, once saved. */
	remoteId: z.string().nullable(),
	/** Why the last try failed. */
	error: z.string().nullable(),
	attempts: z.number().int(),
	/** When Hotaru tries a failed save again on its own. Null: it doesn't. */
	nextAttemptAt: z.iso.datetime().nullable(),
	savedAt: z.iso.datetime().nullable(),
	updatedAt: z.iso.datetime()
});
export type RaindropSave = z.infer<typeof raindropSave>;

/**
 * GET and POST /api/v1/items/:id/raindrop. A failed POST answers 502 with this body too, plus
 * `message`.
 */
export const raindropSaveResponse = z.object({ save: raindropSave.nullable() });
export type RaindropSaveResponse = z.infer<typeof raindropSaveResponse>;

/** What sends an item on to Readwise Reader or MyMind by itself (SI-562). */
export const FORWARD_TRIGGERS = ['star', 'raindrop'] as const;
export const forwardTrigger = z.enum(FORWARD_TRIGGERS);
/** What an item is, for routing: a long read, a video, or a quick read. */
export const ITEM_FORMATS = ['long', 'video', 'quick'] as const;
export const itemFormat = z.enum(ITEM_FORMATS);
export type ItemFormat = z.infer<typeof itemFormat>;
/** Where Readwise Reader puts a new document: Inbox (new), Later, Archive or Feed. */
export const READWISE_LOCATIONS = ['new', 'later', 'archive', 'feed'] as const;
export const readwiseLocation = z.enum(READWISE_LOCATIONS);
export type ReadwiseLocation = z.infer<typeof readwiseLocation>;

const forwardTags = z.array(z.string().max(100)).max(30);

/** The routing and defaults of a Readwise Reader or MyMind connection. */
const forwardSettings = {
	/** What sends an item on by itself: a star, a Raindrop save. Empty: by hand and rules only. */
	sendOn: z.array(forwardTrigger).optional(),
	/** Which items it sends on by itself. */
	formats: z.array(itemFormat).optional(),
	/** A long read takes at least this many minutes. */
	longReadMinutes: z.number().int().optional(),
	/** Tags every item gets. */
	tags: z.array(z.string()).optional()
};

/**
 * GET /api/v1/integrations/readwise and /mymind: your connection and its routing (SI-562). The
 * token or key is never sent back.
 */
export const forwardConnectionResponse = z.object({
	connected: z.boolean(),
	/** MyMind: the access key's id. */
	account: z.string().nullable().optional(),
	...forwardSettings,
	/** Readwise: where new documents go. */
	location: readwiseLocation.optional(),
	/** MyMind: the space items go into. Null: none. */
	spaceId: z.string().nullable().optional(),
	/** The service rejected the credentials (or they can't be read): connect again. */
	lastError: z.string().nullable().optional(),
	connectedAt: z.iso.datetime().optional()
});
export type ForwardConnectionResponse = z.infer<typeof forwardConnectionResponse>;

/** PUT /api/v1/integrations/readwise: connect with a token from readwise.io/access_token. */
export const readwiseConnectRequest = z.object({
	token: z.string().trim().min(1, 'Paste the Readwise access token.').max(500)
});

/** PUT /api/v1/integrations/mymind: connect with an access key from MyMind's extensions page. */
export const mymindConnectRequest = z.object({
	keyId: z.string().trim().min(1, 'Paste the key’s ID.').max(200),
	secret: z.string().trim().min(1, 'Paste the key’s secret.').max(200)
});

const forwardSettingsPatch = {
	sendOn: z.array(forwardTrigger).max(FORWARD_TRIGGERS.length).optional(),
	formats: z.array(itemFormat).max(ITEM_FORMATS.length).optional(),
	longReadMinutes: z.number().int().min(1).max(120).optional(),
	tags: forwardTags.optional()
};
const somethingToChange = (patch: object) =>
	Object.values(patch).some((value) => value !== undefined);

/** PATCH /api/v1/integrations/readwise */
export const readwiseSettingsRequest = z
	.object({ ...forwardSettingsPatch, location: readwiseLocation.optional() })
	.refine(somethingToChange, { message: 'Send a setting to change.' });
export type ReadwiseSettingsRequest = z.infer<typeof readwiseSettingsRequest>;

/** PATCH /api/v1/integrations/mymind */
export const mymindSettingsRequest = z
	.object({ ...forwardSettingsPatch, spaceId: z.string().max(100).nullable().optional() })
	.refine(somethingToChange, { message: 'Send a setting to change.' });
export type MymindSettingsRequest = z.infer<typeof mymindSettingsRequest>;

/** GET /api/v1/integrations/mymind/spaces: your MyMind spaces, by name. */
export const mymindSpacesResponse = z.object({
	spaces: z.array(z.object({ id: z.string(), name: z.string() }))
});
export type MymindSpacesResponse = z.infer<typeof mymindSpacesResponse>;

/** POST /api/v1/items/:id/readwise: send an item now, whatever the routing says. */
export const readwiseSendRequest = z.object({
	tags: forwardTags.optional(),
	/** Default: the connection's location. */
	location: readwiseLocation.optional()
});
export type ReadwiseSendRequest = z.infer<typeof readwiseSendRequest>;

/** POST /api/v1/items/:id/mymind: send an item now, whatever the routing says. */
export const mymindSendRequest = z.object({
	tags: forwardTags.optional(),
	/** Default: the connection's space. Null: no space. */
	spaceId: z.string().max(100).nullable().optional()
});
export type MymindSendRequest = z.infer<typeof mymindSendRequest>;

/** Whether an item went to Readwise Reader or MyMind, and how. */
export const forwardSave = z.object({
	status: saveStatus,
	/** Readwise: the location; MyMind: the space's id. Null: the connection's default. */
	target: z.string().nullable(),
	/** Tags besides the connection's own. */
	tags: z.array(z.string()),
	/** Why it went: by hand (null), a rule, or the routing after a star or Raindrop save. */
	trigger: z.enum(['rule', ...FORWARD_TRIGGERS]).nullable(),
	/** What the item was when it went: long, video or quick. Null: not judged yet. */
	format: itemFormat.nullable(),
	/** The document's or object's id at the service, once there. */
	remoteId: z.string().nullable(),
	/** Why the last try failed. */
	error: z.string().nullable(),
	attempts: z.number().int(),
	/** When Hotaru tries again on its own (or sends a queued item). Null: it doesn't. */
	nextAttemptAt: z.iso.datetime().nullable(),
	savedAt: z.iso.datetime().nullable(),
	updatedAt: z.iso.datetime()
});
export type ForwardSave = z.infer<typeof forwardSave>;

/**
 * GET and POST /api/v1/items/:id/readwise and /mymind. A failed POST answers 502 with this body
 * too, plus `message`.
 */
export const forwardSaveResponse = z.object({ save: forwardSave.nullable() });
export type ForwardSaveResponse = z.infer<typeof forwardSaveResponse>;

/** One of your tags and how many of your sources carry it. */
export const tag = z.object({
	id: z.string(),
	name: z.string(),
	sourceCount: z.number().int()
});
export type Tag = z.infer<typeof tag>;

/** GET /api/v1/tags: your tags by name. */
export const tagsResponse = z.object({ tags: z.array(tag) });
export type TagsResponse = z.infer<typeof tagsResponse>;

/** POST, PATCH /api/v1/tags… : the tag as it is now. */
export const tagResponse = z.object({ tag });
export type TagResponse = z.infer<typeof tagResponse>;

const tagName = z.string().trim().min(1, 'Send the tag’s name.').max(200);

/** POST /api/v1/tags: a new tag on at least one of your sources. */
export const createTagRequest = z.object({
	name: tagName,
	/** The subscriptions that get the tag. A tag exists only while a source carries it. */
	subscriptionIds: z.array(z.string()).min(1, 'Pick at least one source.').max(5000)
});
export type CreateTagRequest = z.infer<typeof createTagRequest>;

/** PATCH /api/v1/tags/:id: rename. */
export const renameTagRequest = z.object({
	name: tagName,
	/** True: when another tag has the name, merge the two. False (default): answer 409. */
	merge: z.boolean().optional()
});
export type RenameTagRequest = z.infer<typeof renameTagRequest>;

/** POST /api/v1/tags/merge: several tags become one. */
export const mergeTagsRequest = z.object({
	tagIds: z.array(z.string()).min(1, 'Send the tags to merge.').max(1000),
	/** The merged tag's name. A tag that already has it is merged in too. */
	name: tagName
});
export type MergeTagsRequest = z.infer<typeof mergeTagsRequest>;

/** One of your keywords (SI-537), with how many of your items have it. */
export const keyword = z.object({
	id: z.string(),
	name: z.string(),
	/** Your interest, −100 (less of this) … +100 (more of this), 0 neutral. */
	weight: z.number().int(),
	/** Not given to new items, and its weight doesn't count. */
	paused: z.boolean(),
	itemCount: z.number().int()
});
export type Keyword = z.infer<typeof keyword>;

/** GET /api/v1/keywords: your keywords by name. */
export const keywordsResponse = z.object({ keywords: z.array(keyword) });

/** POST, PATCH /api/v1/keywords… : the keyword as it is now. */
export const keywordResponse = z.object({ keyword });

/**
 * A topic (SI-552): a broader group of your keywords, made by the AI, such as "Art" over
 * "Painting" and "Photography". Its items are those with any of its keywords.
 */
export const topic = z.object({
	id: z.string(),
	name: z.string(),
	/** Your items with any of its keywords. */
	itemCount: z.number().int(),
	/** Its keywords that have items, most used first. */
	keywords: z.array(z.object({ id: z.string(), name: z.string(), itemCount: z.number().int() }))
});
export type Topic = z.infer<typeof topic>;

/** Whether your keywords were grouped, and whether to group them now. */
export const topicsStatus = z.object({
	/** When the keywords were last grouped (ISO 8601), or null. */
	groupedAt: z.iso.datetime().nullable(),
	/** Keywords with items that are in no topic yet. */
	ungrouped: z.number().int(),
	/** Never grouped, or new keywords waiting for a day: group them now. */
	due: z.boolean()
});
export type TopicsStatus = z.infer<typeof topicsStatus>;

/** GET /api/v1/topics: your topics, the most items first. */
export const topicsResponse = z.object({ topics: z.array(topic), status: topicsStatus });
export type TopicsResponse = z.infer<typeof topicsResponse>;

/** POST /api/v1/topics/group. `ifDue`: group only when the status says it's due. */
export const groupTopicsRequest = z.object({ ifDue: z.boolean().optional() });

/** POST /api/v1/topics/group: the topics after grouping, and whether a grouping ran. */
export const groupTopicsResponse = topicsResponse.extend({
	grouped: z.boolean(),
	/** What the grouping cost, in US dollars. 0 when none ran. */
	costUsd: z.number()
});
export type GroupTopicsResponse = z.infer<typeof groupTopicsResponse>;

const keywordName = z.string().trim().min(1, 'Send the keyword’s name.').max(200);
const keywordWeight = z.number().int().min(-100).max(100);

/** POST /api/v1/keywords: a keyword before any item has it, to weigh a topic from the start. */
export const createKeywordRequest = z.object({
	name: keywordName,
	weight: keywordWeight.optional()
});
export type CreateKeywordRequest = z.infer<typeof createKeywordRequest>;

/** PATCH /api/v1/keywords/:id: rename, weigh or pause. */
export const keywordPatchRequest = z
	.object({
		name: keywordName.optional(),
		/** With `name`. True: when another keyword has the name, merge the two. Else 409. */
		merge: z.boolean().optional(),
		weight: keywordWeight.optional(),
		paused: z.boolean().optional()
	})
	.refine((p) => p.name !== undefined || p.weight !== undefined || p.paused !== undefined, {
		message: 'Send name, weight or paused.'
	});
export type KeywordPatchRequest = z.infer<typeof keywordPatchRequest>;

/** POST /api/v1/keywords/merge: several keywords become one. */
export const mergeKeywordsRequest = z.object({
	keywordIds: z.array(z.string()).min(1, 'Send the keywords to merge.').max(1000),
	/** The merged keyword's name. A keyword that already has it is merged in too. */
	name: keywordName
});

// The AI item pipeline (SI-533). Kept in step with packages/core/src/db/schema.ts.
const pipelineStatus = z.enum(['queued', 'running', 'done', 'skipped', 'failed']);

/** GET /api/v1/pipeline: your items in the pipeline, most recently changed first. */
export const pipelineQuery = z.object({
	status: pipelineStatus.optional(),
	limit: z.coerce.number().int().min(1).max(200).default(50),
	/** `nextBefore` of the previous page. */
	before: z.string().max(200).optional()
});

export const pipelineStage = z.object({
	name: z.string(),
	label: z.string(),
	/** item: runs once per item for everyone. user: once per user and item. */
	scope: z.enum(['item', 'user']),
	/** Paid stages are skipped when you are over your AI budget. */
	paid: z.boolean(),
	/** Whether the stage runs for your items. */
	enabled: z.boolean()
});

export const pipelineStep = z.object({
	stage: z.string(),
	status: z.enum(['done', 'skipped', 'failed']),
	/** Why a skipped stage didn't run. */
	reason: z.enum(['disabled', 'budget', 'not_applicable', 'upstream_failed', 'no_key']).nullable(),
	error: z.string().nullable(),
	note: z.string().nullable(),
	finishedAt: z.iso.datetime()
});

export const pipelineExecution = z.object({
	itemId: z.string(),
	title: z.string().nullable(),
	url: z.string().nullable(),
	status: pipelineStatus,
	/** Runs so far, re-runs included. */
	runs: z.number().int(),
	/** Automatic retries after a failure, since it last started fresh: at most 3. */
	retries: z.number().int(),
	/** When a failed item runs again by itself (2, 5, then 15 minutes later). Null: it won't. */
	retryAt: z.iso.datetime().nullable(),
	error: z.string().nullable(),
	queuedAt: z.iso.datetime(),
	startedAt: z.iso.datetime().nullable(),
	finishedAt: z.iso.datetime().nullable(),
	updatedAt: z.iso.datetime(),
	steps: z.array(pipelineStep)
});

/** A source whose pages or transcripts failed in the last 30 days (SI-535). */
export const extractionFailure = z.object({
	sourceId: z.string(),
	title: z.string(),
	/** Items the extract stage ran for. */
	items: z.number().int(),
	/** Of those, items left with the feed's text or a video's description. */
	failed: z.number().int(),
	lastError: z.string().nullable()
});

export const pipelineResponse = z.object({
	stages: z.array(pipelineStage),
	/** Your sources whose extraction failed in the last 30 days, most failures first. */
	extractionFailures: z.array(extractionFailure),
	/** Your items per status, over all pages. */
	counts: z.record(pipelineStatus, z.number().int()),
	executions: z.array(pipelineExecution),
	/** Pass as `before` for the next page. Null: this was the last page. */
	nextBefore: z.string().nullable()
});
export type PipelineResponse = z.infer<typeof pipelineResponse>;

/** PATCH /api/v1/pipeline/stages: turn stages on or off for your items. */
export const pipelineStagesRequest = z.object({
	stages: z.record(z.string(), z.boolean())
});
export type PipelineStagesRequest = z.infer<typeof pipelineStagesRequest>;

export const pipelineStagesResponse = z.object({ stages: z.array(pipelineStage) });

/** POST /api/v1/items/:id/pipeline: run the pipeline for the item again. */
export const pipelineRerunResponse = z.object({ status: z.literal('queued') });

/**
 * POST /api/v1/pipeline/rerun: run the pipeline again for every skipped or failed item. With
 * `statuses`, only those; both by default.
 */
export const pipelineRerunAllRequest = z.object({
	statuses: z
		.array(z.enum(['skipped', 'failed']))
		.min(1)
		.optional()
});
export type PipelineRerunAllRequest = z.infer<typeof pipelineRerunAllRequest>;

export const pipelineRerunAllResponse = z.object({ queued: z.number().int() });

// The cost ledger and the monthly AI budget (SI-534). Amounts are US dollars, as OpenRouter bills.
const costGroup = {
	calls: z.number().int(),
	tokensIn: z.number().int(),
	tokensOut: z.number().int(),
	costUsd: z.number()
};

const stagePerItem = z.object({
	stage: z.string(),
	/** Items the average is over. */
	items: z.number().int(),
	perItemUsd: z.number()
});

/** GET /api/v1/costs: your AI spend today, this month, by stage and by model, and the budget. */
export const costsResponse = z.object({
	budgetUsd: z.number(),
	/** This calendar month so far, in your time zone. */
	spentUsd: z.number(),
	remainingUsd: z.number(),
	/** Paid stages are skipped until `resetsAt`. */
	reached: z.boolean(),
	monthStart: z.iso.datetime(),
	resetsAt: z.iso.datetime(),
	timeZone: z.string(),
	todayUsd: z.number(),
	/** This month so far, plus the last seven days' average for each day that is left. */
	forecastUsd: z.number(),
	byStage: z.array(z.object({ stage: z.string(), items: z.number().int(), ...costGroup })),
	byModel: z.array(z.object({ model: z.string(), kind: z.enum(['model', 'jev']), ...costGroup })),
	/** What each stage cost per item over the last 30 days. */
	perItem: z.array(stagePerItem),
	/** The highest budget your account may set (SI-563). Null: no limit. */
	budgetLimitUsd: z.number().nullable()
});
export type CostsResponse = z.infer<typeof costsResponse>;

// Story timelines (SI-553): how a story developed, and the stories you follow. docs/stories.md

const storyMatch = z.enum(['url', 'jev', 'fallback']);

/** GET /api/v1/stories/:id: the story's items you can see, oldest first, and their sources. */
export const storyResponse = z.object({
	storyId: z.string(),
	/** The title of the first item you can see. */
	title: z.string(),
	startedAt: z.iso.datetime(),
	/** When the newest item joined. */
	updatedAt: z.iso.datetime(),
	following: z.boolean(),
	followedAt: z.iso.datetime().nullable(),
	/** When you last looked at the story, if you follow it. */
	seenAt: z.iso.datetime().nullable(),
	/** Items that joined since then. */
	newCount: z.number().int(),
	entries: z.array(
		z.object({
			itemId: z.string(),
			title: z.string(),
			url: z.string().nullable(),
			sourceId: z.string(),
			sourceTitle: z.string(),
			sourceSiteUrl: z.string().nullable(),
			publishedAt: z.iso.datetime(),
			joinedAt: z.iso.datetime().nullable(),
			/** How it joined the story; null for the item that started it. */
			match: storyMatch.nullable(),
			readAt: z.iso.datetime().nullable(),
			starredAt: z.iso.datetime().nullable(),
			summary: z.string().nullable(),
			/** The first report: the first item you can see. */
			first: z.boolean(),
			/** Joined since you last looked at a story you follow. */
			isNew: z.boolean()
		})
	),
	sources: z.array(
		z.object({
			sourceId: z.string(),
			sourceTitle: z.string(),
			items: z.number().int(),
			firstAt: z.iso.datetime()
		})
	)
});
export type StoryResponse = z.infer<typeof storyResponse>;

const storySummary = z.object({
	storyId: z.string(),
	title: z.string(),
	/** The item that stands for the story in the stream. */
	leadItemId: z.string(),
	startedAt: z.iso.datetime(),
	updatedAt: z.iso.datetime(),
	size: z.number().int(),
	sourceCount: z.number().int(),
	unread: z.number().int(),
	following: z.boolean(),
	newCount: z.number().int()
});
export type StorySummary = z.infer<typeof storySummary>;

/** GET /api/v1/stories: the stories you follow, and the week's stories by day. */
export const storiesResponse = z.object({
	timeZone: z.string(),
	followed: z.array(storySummary),
	/** Stories of two sources or more, by the local day they started, newest first. */
	days: z.array(z.object({ date: z.string(), stories: z.array(storySummary) }))
});
export type StoriesResponse = z.infer<typeof storiesResponse>;

/**
 * PATCH /api/v1/stories/:id. `following`: follow the story, or stop. `seen`: you looked at it,
 * so its updates so far aren't new.
 */
export const storyPatchRequest = z
	.object({
		following: z.boolean().optional(),
		seen: z.literal(true).optional()
	})
	.refine((patch) => patch.following !== undefined || patch.seen !== undefined, {
		message: 'Send following or seen.'
	});
export type StoryPatchRequest = z.infer<typeof storyPatchRequest>;

/** PATCH /api/v1/stories/:id: whether you follow the story now. */
export const storyPatchResponse = z.object({ following: z.boolean() });

// The stats dashboard (SI-555): your last 30 days in numbers. docs/stats.md

const statsSource = z.object({
	subscriptionId: z.string(),
	title: z.string(),
	url: z.string(),
	siteUrl: z.string().nullable(),
	status: sourceStatus,
	paused: z.boolean(),
	lastItemAt: z.iso.datetime().nullable(),
	lastFetchedAt: z.iso.datetime().nullable(),
	consecutiveFailures: z.number().int(),
	lastError: z.string().nullable()
});

const keywordCount = z.object({
	id: z.string(),
	name: z.string(),
	items: z.number().int(),
	/** Items published in the last 7 days, and in the 7 days before. */
	recent: z.number().int(),
	previous: z.number().int()
});

/** GET /api/v1/stats: sources, reading, topics and the system over the last 30 days. */
export const statsResponse = z.object({
	days: z.number().int(),
	timeZone: z.string(),
	since: z.iso.datetime(),
	/** Local dates, oldest first: every per-day series has one value per date. */
	dates: z.array(z.string()),
	sources: z.object({
		total: z.number().int(),
		paused: z.number().int(),
		/** Sources that aren't paused, by status. */
		byStatus: z.record(sourceStatus, z.number().int()),
		dead: z.array(statsSource),
		hibernating: z.array(statsSource),
		failing: z.array(statsSource),
		activity: z.array(
			z.object({
				subscriptionId: z.string(),
				title: z.string(),
				status: sourceStatus,
				paused: z.boolean(),
				items: z.number().int(),
				perDay: z.number(),
				/** Marked read in any way: opened, scrolled past, Mark all as read or a rule. */
				read: z.number().int(),
				/** Opened: in the reader, on its page or as the original. Real reads. */
				opened: z.number().int(),
				/** `opened` of `items`, 0–1. Null under 5 items. */
				openedShare: z.number().nullable(),
				starred: z.number().int(),
				scored: z.number().int(),
				/** Scored items with Hype (Signal) of 50 or more, 0–1. Null under 5 scored items. */
				hypeShare: z.number().nullable(),
				signalShare: z.number().nullable()
			})
		)
	}),
	reading: z.object({
		arrived: z.array(z.number().int()),
		/** Opened per day: in the reader, on its page or as the original. Real reads. */
		opened: z.array(z.number().int()),
		/** Marked read without being opened: scrolled past, Mark all as read, `m` or a rule. */
		markedRead: z.array(z.number().int()),
		starred: z.array(z.number().int()),
		/** Opened per hour of the day, 0–23 in your time zone. */
		byHour: z.array(z.number().int()),
		totals: z.object({
			arrived: z.number().int(),
			opened: z.number().int(),
			markedRead: z.number().int(),
			starred: z.number().int()
		})
	}),
	topics: z.object({
		top: z.array(keywordCount),
		rising: z.array(keywordCount),
		falling: z.array(keywordCount),
		topics: z.array(z.object({ name: z.string(), items: z.number().int() }))
	}),
	system: z.object({
		fetch: z.object({
			active: z.number().int(),
			/** Fetched fine on their last try. A snapshot, not a history. */
			healthy: z.number().int(),
			rate: z.number().nullable()
		}),
		pipeline: z.object({
			done: z.array(z.number().int()),
			skipped: z.array(z.number().int()),
			failed: z.array(z.number().int()),
			waiting: z.number().int()
		}),
		costs: z.object({
			perDay: z.array(z.number()),
			budgetUsd: z.number(),
			spentUsd: z.number(),
			forecastUsd: z.number(),
			reached: z.boolean(),
			monthStart: z.iso.datetime(),
			resetsAt: z.iso.datetime()
		})
	})
});
export type StatsResponse = z.infer<typeof statsResponse>;

/** POST /api/v1/subscriptions/unsubscribe-dead: stop following these sources if they're dead. */
export const unsubscribeDeadRequest = z.object({
	subscriptionIds: z.array(z.string()).min(1).max(1000)
});
export type UnsubscribeDeadRequest = z.infer<typeof unsubscribeDeadRequest>;

export const unsubscribeDeadResponse = z.object({
	/** The titles of the sources you no longer follow. Ones that aren't dead stay. */
	removed: z.array(z.string())
});

/** PUT /api/v1/costs/budget: your monthly AI budget. 0 turns paid stages off. */
export const aiBudgetRequest = z.object({
	budgetUsd: z.number().min(0).max(1000)
});
export type AiBudgetRequest = z.infer<typeof aiBudgetRequest>;

/** GET /api/v1/costs/estimate: what running your paid stages over `items` items would cost. */
export const costEstimateQuery = z.object({
	items: z.coerce.number().int().min(1).max(100_000)
});

export const costEstimateResponse = z.object({
	items: z.number().int(),
	/** From what the stages cost per item over the last 30 days. */
	costUsd: z.number(),
	perItemUsd: z.number(),
	/** Paid stages with no calls in the last 30 days: not part of the estimate. */
	unknownStages: z.array(z.string()),
	/** Whether it fits in what is left of this month's budget. */
	fitsBudget: z.boolean()
});
export type CostEstimateResponse = z.infer<typeof costEstimateResponse>;

// The gate (SI-539): is an item worth your attention? docs/gate.md

/** GET /api/v1/gate: your gate settings. */
export const gateSettingsResponse = z.object({
	/** What you read about, one interest per line. Empty: your tags' names. */
	interests: z.string(),
	/** The interests the gate uses: these, or your tags. */
	readerInterests: z.array(z.string()),
	/** Items below this worth (0–1) are filtered out. */
	threshold: z.number(),
	defaultThreshold: z.number(),
	/** Items the gate filtered out of your stream. */
	filteredCount: z.number().int()
});
export type GateSettingsResponse = z.infer<typeof gateSettingsResponse>;

/** PUT /api/v1/gate: change what you send. A new threshold applies to judged items at once. */
export const gateSettingsRequest = z
	.object({
		interests: z.string().max(4000).optional(),
		threshold: z.number().min(0.05).max(0.95).optional()
	})
	.refine((p) => p.interests !== undefined || p.threshold !== undefined, {
		message: 'Send interests or threshold.'
	});
export type GateSettingsRequest = z.infer<typeof gateSettingsRequest>;

const rankingFactor = z.number().min(0).max(3);

/**
 * GET /api/v1/ranking: how much each part of the For you rank counts (SI-542). A factor goes
 * from 0 (off) to 3; 1 is the default.
 */
export const rankingSettingsResponse = z.object({
	keywords: z.number(),
	source: z.number(),
	signal: z.number(),
	facts: z.number(),
	hype: z.number(),
	/** How many sources carry the story (SI-540). */
	story: z.number(),
	/** After this many hours an item has lost one point to its age. */
	halfLifeHours: z.number().int()
});
export type RankingSettingsResponse = z.infer<typeof rankingSettingsResponse>;

/** PUT /api/v1/ranking: change what you send. The stream ranks with it at once. */
export const rankingSettingsRequest = z
	.object({
		keywords: rankingFactor.optional(),
		source: rankingFactor.optional(),
		signal: rankingFactor.optional(),
		facts: rankingFactor.optional(),
		hype: rankingFactor.optional(),
		story: rankingFactor.optional(),
		halfLifeHours: z.number().int().min(1).max(720).optional()
	})
	.refine((p) => Object.values(p).some((value) => value !== undefined), {
		message: 'Send at least one factor or halfLifeHours.'
	});
export type RankingSettingsRequest = z.infer<typeof rankingSettingsRequest>;

/** The languages a summary can be written in (SI-536). `original`: the item's own language. */
export const summaryLanguage = z.enum([
	'original',
	'en',
	'de',
	'fr',
	'es',
	'it',
	'pt',
	'nl',
	'sv',
	'pl',
	'ja',
	'zh',
	'ko'
]);
export type SummaryLanguage = z.infer<typeof summaryLanguage>;

/** GET /api/v1/summaries: your summary settings. */
export const summarySettingsResponse = z.object({
	/** The language summaries are written in. Titles stay as they are. */
	language: summaryLanguage,
	defaultLanguage: summaryLanguage
});
export type SummarySettingsResponse = z.infer<typeof summarySettingsResponse>;

/** PUT /api/v1/summaries: a new language applies to items summarized from then on. */
export const summarySettingsRequest = z.object({ language: summaryLanguage });
export type SummarySettingsRequest = z.infer<typeof summarySettingsRequest>;

/**
 * The source weights the apps offer (SI-538), neutral in the middle. The API takes any weight
 * from 0.1 to 2.
 */
export const WEIGHT_STEPS = [
	{ weight: 0.25, label: 'Much less' },
	{ weight: 0.5, label: 'Less' },
	{ weight: 1, label: 'Neutral' },
	{ weight: 1.5, label: 'More' },
	{ weight: 2, label: 'Much more' }
] as const;

/** The index of the step nearest to a weight. */
export function weightStepIndex(weight: number): number {
	return WEIGHT_STEPS.reduce(
		(best, step, i) =>
			Math.abs(step.weight - weight) < Math.abs(WEIGHT_STEPS[best]!.weight - weight) ? i : best,
		0
	);
}

/** How often the AI agrees with your labels (SI-545): verdicts compared, agreed, the rate. */
export const agreement = z.object({
	total: z.number().int(),
	agree: z.number().int(),
	/** agree / total, 0–1. Null without anything to compare. */
	rate: z.number().nullable()
});

/**
 * GET /api/v1/labels: your labeled items where the AI disagrees, most recently labeled first,
 * and the agreement rate over all your labels (SI-545). docs/labels.md
 */
export const labelsResponse = z.object({
	agreement: z.object({
		/** Labeled items, scored or not. */
		labeled: z.number().int(),
		overall: agreement,
		byLabel: z.object({ signal: agreement, facts: agreement, hype: agreement })
	}),
	disagreements: z.array(
		streamItem.extend({
			/** Per label: your verdict, the AI's score (0–1, null unscored), and whether they agree. */
			verdicts: z.array(
				z.object({
					label: itemLabel,
					mine: z.boolean(),
					ai: z.number().nullable(),
					agrees: z.boolean().nullable()
				})
			)
		})
	),
	/** Pass as `cursor` for the next page. Null: this was the last page. */
	nextCursor: z.string().nullable()
});
export type LabelsResponse = z.infer<typeof labelsResponse>;

/** A weight change from the feedback loop (SI-546). docs/feedback.md */
export const tasteChange = z.object({
	id: z.string(),
	reviewId: z.string(),
	/** A keyword's weight (−100 … +100) or a source's (0.1–2). */
	kind: z.enum(['keyword', 'source']),
	/** The keyword's or the subscription's ID. */
	targetId: z.string(),
	name: z.string(),
	fromWeight: z.number(),
	toWeight: z.number(),
	/** Net votes behind it: up minus down. */
	votes: z.number().int(),
	/** applied, proposed (waiting for you), undone, dismissed. */
	status: z.enum(['applied', 'proposed', 'undone', 'dismissed']),
	/** For people: "Svelte 0 → +10", "The Verge 1 → 0.9". */
	text: z.string(),
	createdAt: z.iso.datetime(),
	decidedAt: z.iso.datetime().nullable()
});
export type TasteChange = z.infer<typeof tasteChange>;

/** A taste review: what the feedback loop learned in a period, and why. */
export const tasteReview = z.object({
	id: z.string(),
	since: z.iso.datetime(),
	until: z.iso.datetime(),
	votes: z.number().int(),
	labels: z.number().int(),
	/** The AI's agreement with the period's labels, 0–1. */
	agreement: z.number().nullable(),
	summary: z.string(),
	createdAt: z.iso.datetime()
});

/**
 * GET /api/v1/taste: the last reviews, open proposals, the change log, and the agreement rate
 * between the AI and your labels, overall and per week (SI-546).
 */
export const tasteResponse = z.object({
	reviews: z.array(tasteReview),
	proposals: z.array(tasteChange),
	changes: z.array(tasteChange),
	agreementByWeek: z.array(agreement.extend({ start: z.iso.datetime() })),
	agreement: labelsResponse.shape.agreement
});
export type TasteResponse = z.infer<typeof tasteResponse>;

/** POST /api/v1/taste/review: the review just made, or null when there was nothing new. */
export const tasteReviewResponse = z.object({ review: tasteReview.nullable() });

/** POST /api/v1/taste/changes/:id: undo an applied change, apply or dismiss a proposal. */
export const tasteChangeRequest = z.object({ action: z.enum(['undo', 'apply', 'dismiss']) });
export type TasteChangeRequest = z.infer<typeof tasteChangeRequest>;

// Filters and mute words (SI-554). Kept in step with packages/core/src/services/filters.ts.

/**
 * One condition of a filter rule. text: the words or phrase, as whole words in any case, anywhere
 * or only in the title, the text or the author; with `negate`, an item without them, such as
 * everything from a channel except one topic. source: an item of a source you follow. video: a
 * YouTube Short or live stream.
 */
export const filterCondition = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('text'),
		field: z.enum(['any', 'title', 'content', 'author']),
		value: z.string().trim().min(1, 'Type the words to mute.').max(100),
		negate: z.boolean().optional()
	}),
	z.object({ type: z.literal('source'), sourceId: z.string().min(1).max(64) }),
	z.object({ type: z.literal('video'), kind: z.enum(['short', 'live']) })
]);
export type FilterCondition = z.infer<typeof filterCondition>;

const filterConditions = z
	.array(filterCondition)
	.min(1, 'Add at least one condition.')
	.max(5, 'A rule has at most 5 conditions.');

/** A filter rule: an item that meets all its conditions is muted, out of the stream and the AI. */
export const filterRule = z.object({
	id: z.string(),
	name: z.string(),
	/** The conditions in words, such as "“election” anywhere and from The Daily". */
	description: z.string(),
	conditions: z.array(filterCondition),
	enabled: z.boolean(),
	/** When the rule stops muting; its items come back. Null: never. */
	expiresAt: z.iso.datetime().nullable(),
	/** active: muting. paused: turned off. expired: past expiresAt. */
	status: z.enum(['active', 'paused', 'expired']),
	/** Items it mutes now. */
	mutedCount: z.number().int(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime()
});
export type FilterRule = z.infer<typeof filterRule>;

/** GET /api/v1/filters: your rules, newest first. */
export const filtersResponse = z.object({ rules: z.array(filterRule) });

/** POST, PATCH /api/v1/filters…: the rule as it is now. */
export const filterResponse = z.object({ rule: filterRule });

const filterName = z.string().trim().max(100);

/** POST /api/v1/filters: a rule, which mutes what it matches at once. */
export const createFilterRequest = z.object({
	/** Without one, the rule is named after its conditions: "Mute “election” anywhere". */
	name: filterName.nullable().optional(),
	conditions: filterConditions,
	enabled: z.boolean().optional(),
	/** When it stops muting, such as in 7 days. Null or left out: never. */
	expiresAt: z.iso.datetime().nullable().optional()
});
export type CreateFilterRequest = z.infer<typeof createFilterRequest>;

/** PATCH /api/v1/filters/:id: rename, change the conditions, turn on or off, set the expiry. */
export const filterPatchRequest = z
	.object({
		name: filterName.nullable().optional(),
		conditions: filterConditions.optional(),
		enabled: z.boolean().optional(),
		expiresAt: z.iso.datetime().nullable().optional()
	})
	.refine((p) => Object.values(p).some((v) => v !== undefined), {
		message: 'Send name, conditions, enabled or expiresAt.'
	});
export type FilterPatchRequest = z.infer<typeof filterPatchRequest>;

/** POST /api/v1/filters/preview: what a rule would mute. */
export const filterPreviewRequest = z.object({
	conditions: filterConditions,
	/** While editing a rule: count the items it mutes now too. */
	ruleId: z.string().max(64).optional()
});
export type FilterPreviewRequest = z.infer<typeof filterPreviewRequest>;

/** "This rule would hide 23 items", and the newest of them. */
export const filterPreviewResponse = z.object({
	count: z.number().int(),
	items: z.array(
		z.object({
			itemId: z.string(),
			title: z.string(),
			sourceTitle: z.string(),
			publishedAt: z.iso.datetime()
		})
	)
});
export type FilterPreview = z.infer<typeof filterPreviewResponse>;

// Rules: actions on new items that meet the conditions. Kept in step with
// packages/core/src/services/action-rules.ts. docs/rules.md

/**
 * One action of a rule. read: mark the item read. star: star it. raindrop: save it to your
 * Raindrop, into `collectionId` (default: your default collection) with `tags`.
 */
export const ruleAction = z.discriminatedUnion('type', [
	z.object({ type: z.literal('read') }),
	z.object({ type: z.literal('star') }),
	z.object({
		type: z.literal('raindrop'),
		collectionId: z.number().int().optional(),
		tags: z.array(z.string().max(100)).max(30).optional()
	}),
	z.object({
		type: z.literal('readwise'),
		location: readwiseLocation.optional(),
		tags: z.array(z.string().max(100)).max(30).optional()
	}),
	z.object({
		type: z.literal('mymind'),
		spaceId: z.string().max(100).optional(),
		tags: z.array(z.string().max(100)).max(30).optional()
	})
]);
export type RuleAction = z.infer<typeof ruleAction>;

const ruleActions = z
	.array(ruleAction)
	.min(1, 'Choose at least one action.')
	.max(5, 'Each action only once.');

/** A rule: when a new item meets all its conditions, its actions run. */
export const actionRule = z.object({
	id: z.string(),
	name: z.string(),
	/** The conditions in words, such as "“svelte” in the title and from The Daily". */
	description: z.string(),
	conditions: z.array(filterCondition),
	actions: z.array(ruleAction),
	/** The actions in words: "mark as read and star". */
	actionsDescription: z.string(),
	enabled: z.boolean(),
	/** active: runs on new items. paused: turned off. */
	status: z.enum(['active', 'paused']),
	/** Items it ran on since it was made. */
	appliedCount: z.number().int(),
	lastAppliedAt: z.iso.datetime().nullable(),
	/**
	 * raindrop_not_connected, readwise_not_connected, mymind_not_connected: an action that can't
	 * run until that service is connected again.
	 */
	warnings: z.array(
		z.enum(['raindrop_not_connected', 'readwise_not_connected', 'mymind_not_connected'])
	),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime()
});
export type ActionRule = z.infer<typeof actionRule>;

/** GET /api/v1/rules: your rules, newest first. */
export const actionRulesResponse = z.object({ rules: z.array(actionRule) });

/** POST, PATCH /api/v1/rules…: the rule as it is now. */
export const actionRuleResponse = z.object({ rule: actionRule });

/** POST /api/v1/rules: a rule, which runs on items that arrive from now on. */
export const createActionRuleRequest = z.object({
	/** Without one, the rule is named after its actions and conditions: "Star: “svelte” anywhere". */
	name: filterName.nullable().optional(),
	conditions: filterConditions,
	actions: ruleActions,
	enabled: z.boolean().optional()
});
export type CreateActionRuleRequest = z.infer<typeof createActionRuleRequest>;

/** PATCH /api/v1/rules/:id: rename, change the conditions or actions, turn on or off. */
export const actionRulePatchRequest = z
	.object({
		name: filterName.nullable().optional(),
		conditions: filterConditions.optional(),
		actions: ruleActions.optional(),
		enabled: z.boolean().optional()
	})
	.refine((p) => Object.values(p).some((v) => v !== undefined), {
		message: 'Send name, conditions, actions or enabled.'
	});
export type ActionRulePatchRequest = z.infer<typeof actionRulePatchRequest>;

/** POST /api/v1/rules/preview: which of your items the conditions match now. */
export const actionRulePreviewRequest = z.object({ conditions: filterConditions });
export type ActionRulePreviewRequest = z.infer<typeof actionRulePreviewRequest>;

// The agent chat (SI-547). Kept in step with packages/core/src/agent/chat.ts.

export const chatMessage = z.object({
	/** Increasing, in conversation order. */
	id: z.number().int(),
	/**
	 * user and assistant: what they wrote. tool: a tool call's result (SI-549), `tool` names it.
	 * event: what you decided about a change the agent asked to make.
	 */
	role: z.enum(['user', 'assistant', 'tool', 'event']),
	text: z.string(),
	at: z.iso.datetime(),
	tool: z.string().optional(),
	isError: z.boolean().optional(),
	/** A user message: the items you sent with it (SI-550), which the agent can look up by ID. */
	quotes: z
		.array(z.object({ itemId: z.string(), title: z.string(), source: z.string() }))
		.optional(),
	/** A show_view result (SI-548): the view the agent showed. Its items: POST /api/v1/views/resolve. */
	get view() {
		return viewSpec.optional();
	}
});
export type ChatMessage = z.infer<typeof chatMessage>;

/** GET /api/v1/chat, and each `chat` event of /api/v1/chat/events: your chat as it is now. */
export const chatResponse = z.object({
	/** The newest messages, oldest first. */
	messages: z.array(chatMessage),
	/** The agent is answering. */
	busy: z.boolean(),
	/** What the agent has written so far, while it answers. */
	pending: z.string().nullable(),
	/** Why the last message got no answer, such as a model error. */
	failure: z.string().nullable(),
	/**
	 * The last message got no answer because OpenRouter refused your own key (SI-576): replace or
	 * remove it under Settings → Costs. `failure` says why.
	 */
	keyRefused: z.boolean().optional(),
	/** Changes the agent asked for that wait for you to confirm (SI-549), oldest first. */
	actions: z.array(
		z.object({
			id: z.string(),
			tool: z.string(),
			summary: z.string(),
			createdAt: z.iso.datetime()
		})
	)
});
export type ChatResponse = z.infer<typeof chatResponse>;

/** POST /api/v1/chat: a message to the agent. */
export const chatMessageRequest = z.object({
	text: z.string().trim().min(1, 'Write a message.').max(4000),
	/** The same ID sends the message once, also when a client retries. */
	requestId: z.string().min(1).max(100).optional(),
	/** Items of your stream to send with the message (SI-550), at most 5. */
	itemIds: z.array(z.string().min(1).max(64)).max(5, 'Send at most 5 items.').optional()
});
export type ChatMessageRequest = z.infer<typeof chatMessageRequest>;

/** POST /api/v1/chat: the message was handed to the agent. */
export const chatSendResponse = z.object({ submissionId: z.number().int() });

// The agent's tools (SI-549). Kept in step with packages/core/src/agent/tools.ts.

/** One of the agent's tools: read looks only, write changes and logs, destructive asks first. */
export const agentTool = z.object({
	name: z.string(),
	description: z.string(),
	kind: z.enum(['read', 'write', 'destructive'])
});
export type AgentTool = z.infer<typeof agentTool>;

/** GET /api/v1/agent/tools: every tool the agent has. */
export const agentToolsResponse = z.object({ tools: z.array(agentTool) });

/** A change the agent made, or asked to make. */
export const agentAction = z.object({
	id: z.string(),
	tool: z.string(),
	args: z.record(z.string(), z.unknown()),
	summary: z.string(),
	status: z.enum(['pending', 'applied', 'cancelled', 'undone', 'failed']),
	/** Applied and can be taken back. */
	undoable: z.boolean(),
	error: z.string().nullable(),
	createdAt: z.iso.datetime(),
	decidedAt: z.iso.datetime().nullable(),
	undoneAt: z.iso.datetime().nullable()
});
export type AgentAction = z.infer<typeof agentAction>;

/** GET /api/v1/agent/actions: the agent's changes, newest first. */
export const agentActionsResponse = z.object({ actions: z.array(agentAction) });

/** POST /api/v1/agent/actions/:id: confirm or cancel a pending change, undo an applied one. */
export const agentActionRequest = z.object({ action: z.enum(['confirm', 'cancel', 'undo']) });
export type AgentActionRequest = z.infer<typeof agentActionRequest>;

// Views the agent shows (SI-548). Kept in step with packages/core/src/agent/views.ts, whose JSON
// Schema is the one the server checks specs against: these types are for clients that build one.

const viewItemId = z.string().min(1).max(64);
const viewBlockTitle = z.string().min(1).max(120).optional();
const viewScore = z.number().int().min(0).max(100).optional();

/** One block of a view: what to show, never the items' text. */
export const viewBlock = z.discriminatedUnion('type', [
	z.strictObject({
		type: z.literal('card_list'),
		title: viewBlockTitle,
		/** These items, in this order; or leave out and find them with the fields below. */
		item_ids: z.array(viewItemId).min(1).max(20).optional(),
		/** The keyword with this name, or else a full-text search for these words. */
		about: z.string().min(1).max(100).optional(),
		/** Only items of the sources you tagged with this tag, by its name. */
		tag: z.string().min(1).max(100).optional(),
		/** Only items with a keyword in this topic, by its name. */
		topic: z.string().min(1).max(100).optional(),
		since_days: z.number().int().min(1).max(365).optional(),
		sort: z.enum(['newest', 'foryou', 'signal', 'facts', 'hype']).optional(),
		min_signal: viewScore,
		min_facts: viewScore,
		max_hype: viewScore,
		unread_only: z.boolean().optional(),
		limit: z.number().int().min(1).max(20).optional()
	}),
	z.strictObject({ type: z.literal('story'), title: viewBlockTitle, item_id: viewItemId }),
	z.strictObject({
		type: z.literal('comparison'),
		title: viewBlockTitle,
		item_ids: z.array(viewItemId).min(2).max(4)
	}),
	z.strictObject({
		type: z.literal('table'),
		title: viewBlockTitle,
		columns: z.array(z.string().min(1).max(40)).min(1).max(6),
		rows: z.array(z.array(z.union([z.string().max(200), z.number()])).max(6)).max(50)
	}),
	z.strictObject({
		type: z.literal('chart'),
		title: viewBlockTitle,
		kind: z.enum(['bar', 'line']),
		labels: z.array(z.string().min(1).max(40)).min(1).max(31),
		series: z
			.array(
				z.strictObject({ name: z.string().min(1).max(40), values: z.array(z.number()).max(31) })
			)
			.min(1)
			.max(3),
		unit: z.string().min(1).max(12).optional()
	}),
	z.strictObject({
		type: z.literal('keyword_cloud'),
		title: viewBlockTitle,
		limit: z.number().int().min(1).max(80).optional()
	})
]);
export type ViewBlock = z.infer<typeof viewBlock>;

/** A view's spec: a title and 1–6 blocks. */
export const viewSpec = z.strictObject({
	title: z.string().min(1).max(120),
	blocks: z.array(viewBlock).min(1).max(6)
});
export type ViewSpec = z.infer<typeof viewSpec>;

/** An item as a view shows it, from your stream. */
export const viewCard = z.object({
	itemId: z.string(),
	title: z.string(),
	url: z.string().nullable(),
	sourceTitle: z.string(),
	publishedAt: z.iso.datetime(),
	summary: z.string().nullable(),
	/** 0–1, null when not scored. */
	signal: z.number().nullable(),
	facts: z.number().nullable(),
	hype: z.number().nullable(),
	keywords: z.array(z.string()),
	/** It has an image: GET /api/v1/items/:id/image. */
	image: z.boolean(),
	read: z.boolean(),
	starred: z.boolean(),
	storySize: z.number().int()
});
export type ViewCard = z.infer<typeof viewCard>;

const resolvedBase = { title: z.string().nullable(), error: z.string().nullable() };

/** A block with your items, stories and keywords filled in. */
export const resolvedViewBlock = z.discriminatedUnion('type', [
	z.object({
		...resolvedBase,
		type: z.literal('card_list'),
		items: z.array(viewCard),
		/** How `about` was read: as a keyword, or as a full-text search. */
		matched: z
			.union([z.object({ keyword: z.string() }), z.object({ search: z.string() })])
			.nullable()
	}),
	z.object({
		...resolvedBase,
		type: z.literal('story'),
		lead: viewCard.nullable(),
		coverage: z.array(
			z.object({
				itemId: z.string(),
				title: z.string(),
				sourceTitle: z.string(),
				publishedAt: z.iso.datetime()
			})
		)
	}),
	z.object({ ...resolvedBase, type: z.literal('comparison'), items: z.array(viewCard) }),
	z.object({
		...resolvedBase,
		type: z.literal('table'),
		columns: z.array(z.string()),
		rows: z.array(z.array(z.union([z.string(), z.number()])))
	}),
	z.object({
		...resolvedBase,
		type: z.literal('chart'),
		kind: z.enum(['bar', 'line']),
		labels: z.array(z.string()),
		series: z.array(z.object({ name: z.string(), values: z.array(z.number()) })),
		unit: z.string().nullable()
	}),
	z.object({
		...resolvedBase,
		type: z.literal('keyword_cloud'),
		keywords: z.array(
			z.object({
				name: z.string(),
				weight: z.number(),
				itemCount: z.number().int(),
				paused: z.boolean()
			})
		)
	})
]);
export type ResolvedViewBlock = z.infer<typeof resolvedViewBlock>;

export const resolvedView = z.object({ title: z.string(), blocks: z.array(resolvedViewBlock) });
export type ResolvedView = z.infer<typeof resolvedView>;

/** POST /api/v1/views/resolve: a spec to fill in. The server checks it. */
export const viewResolveRequest = z.object({ spec: z.unknown() });
/** POST /api/v1/views/resolve. */
export const viewResolveResponse = z.object({ view: resolvedView });

/** A view you pinned. `spec` is null when it no longer passes the check; `problems` says why. */
export const savedView = z.object({
	id: z.string(),
	title: z.string(),
	spec: viewSpec.nullable(),
	problems: z.array(z.string()),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime()
});
export type SavedView = z.infer<typeof savedView>;

/** POST /api/v1/views: pins a view. */
export const saveViewRequest = z.object({
	spec: z.unknown(),
	title: z.string().trim().min(1).max(120).optional()
});
/** PATCH /api/v1/views/:id: renames it, changes its spec, or both. The server checks the spec. */
export const updateViewRequest = z
	.object({ title: z.string().trim().min(1).max(120).optional(), spec: z.unknown().optional() })
	.refine((body) => body.title !== undefined || body.spec !== undefined, {
		message: 'Send a title or a spec.'
	});
export type UpdateViewRequest = z.infer<typeof updateViewRequest>;

export const savedViewResponse = z.object({ view: savedView });
export const savedViewsResponse = z.object({ views: z.array(savedView) });
/** GET /api/v1/views/:id: the view, with today's items; `resolved` null for an invalid spec. */
export const savedViewDetailResponse = z.object({
	view: savedView,
	resolved: resolvedView.nullable()
});

// Your own checks (SI-567). Kept in step with packages/core/src/services/checks.ts.

export const CHECK_TYPES = ['yesno', 'scale', 'choice'] as const;
export const CHECK_COLORS = ['sides', 'high_good', 'low_good'] as const;
/** The Lucide icons a check can use. */
export const CHECK_ICONS = [
	'scale',
	'landmark',
	'vote',
	'flag',
	'megaphone',
	'badge-dollar-sign',
	'shopping-cart',
	'bot',
	'cpu',
	'brain',
	'lightbulb',
	'graduation-cap',
	'book-open',
	'microscope',
	'heart',
	'thumbs-up',
	'face-slightly-smiling',
	'face-angry',
	'flame',
	'shield',
	'eye',
	'compass',
	'globe',
	'leaf',
	'users',
	'hammer',
	'sparkles',
	'circle-question-mark'
] as const;
export type CheckIcon = (typeof CHECK_ICONS)[number];

/**
 * A check you defined: a question jev answers for every item, next to Hype, Facts and Signal.
 * `yesno`: the probability of `high` (Yes). `scale`: a position between `low` and `high`, on
 * `levels` levels (`scaleLabels` says how jev is asked them). `choice`: one of `options`.
 * `colors`: `sides` (neither end is bad), `high_good`, `low_good`.
 */
export const check = z.object({
	id: z.string(),
	name: z.string(),
	icon: z.enum(CHECK_ICONS),
	type: z.enum(CHECK_TYPES),
	question: z.string(),
	low: z.string().nullable(),
	high: z.string().nullable(),
	levels: z.number().int().nullable(),
	options: z.array(z.string()).nullable(),
	scaleLabels: z.array(z.string()).nullable(),
	colors: z.enum(CHECK_COLORS),
	enabled: z.boolean(),
	position: z.number().int(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime()
});
export type Check = z.infer<typeof check>;

/** GET /api/v1/checks: your checks, in their order. */
export const checksResponse = z.object({ checks: z.array(check) });
/** POST, PATCH /api/v1/checks…: the check as it is now. */
export const checkResponse = z.object({ check: check });

/** POST /api/v1/checks: a new check. Defaults: 5 levels for a scale, No and Yes for a yes/no. */
export const createCheckRequest = z.object({
	name: z.string().trim().min(1).max(40),
	icon: z.enum(CHECK_ICONS),
	type: z.enum(CHECK_TYPES),
	question: z.string().trim().min(1).max(300),
	low: z.string().trim().max(80).nullable().optional(),
	high: z.string().trim().max(80).nullable().optional(),
	levels: z.number().int().min(2).max(10).nullable().optional(),
	options: z.array(z.string().trim().min(1).max(60)).min(2).max(8).nullable().optional(),
	colors: z.enum(CHECK_COLORS).optional(),
	enabled: z.boolean().optional()
});
export type CreateCheckRequest = z.infer<typeof createCheckRequest>;

/**
 * PATCH /api/v1/checks/:id. Changing what it asks (type, question, ends, levels, options) drops
 * its answers; a new name, icon, colors, order or turning it on or off keeps them.
 */
export const checkPatchRequest = createCheckRequest
	.partial()
	.extend({ position: z.number().int().min(0).max(1000).optional() });
export type CheckPatchRequest = z.infer<typeof checkPatchRequest>;

/** POST /api/v1/checks/preview: what jev answers for your newest items. */
export const checkPreviewResponse = z.object({
	/** The draft as it would be saved, with the id `preview`. */
	check: check.omit({ enabled: true, position: true, createdAt: true, updatedAt: true }),
	items: z.array(
		z.object({
			itemId: z.string(),
			title: z.string(),
			sourceTitle: z.string(),
			publishedAt: z.iso.datetime(),
			/** Null when jev gave no answer. `checkId` is `preview`. */
			answer: checkAnswer.nullable()
		})
	),
	/** What the preview cost, in US dollars. */
	costUsd: z.number(),
	model: z.string().nullable()
});
export type CheckPreviewResponse = z.infer<typeof checkPreviewResponse>;

// Account (SI-558) -----------------------------------------------------------------------

/** GET and PATCH /api/v1/me/preferences: how the app reads and writes for you. */
export const readingPreferencesResponse = z.object({
	/** When an item counts as read: when opened, or when scrolled past. */
	markReadOn: z.enum(['open', 'scroll']),
	/** Leave YouTube Shorts out of the stream. */
	hideShorts: z.boolean(),
	/** Leave YouTube live streams and premieres out of the stream. */
	hideLive: z.boolean(),
	/** How dates are written: auto follows the browser's language. */
	dateFormat: z.enum(['auto', 'eu', 'us', 'iso'])
});
export type ReadingPreferencesResponse = z.infer<typeof readingPreferencesResponse>;

/** PATCH /api/v1/me/preferences: unsent fields stay. */
export const readingPreferencesRequest = readingPreferencesResponse
	.partial()
	.refine((patch) => Object.keys(patch).length > 0, 'Send at least one preference.');
export type ReadingPreferencesRequest = z.infer<typeof readingPreferencesRequest>;

// Notifications (SI-583) -----------------------------------------------------------------

/** GET and PATCH /api/v1/me/notifications: the app badge and push notifications. All off by default. */
export const notificationSettingsResponse = z.object({
	/** The unread count on the installed app's icon. */
	badge: z.boolean(),
	/** Push only for items of sources marked "Notify me". */
	onlyChosenSources: z.boolean(),
	/** Push only for items with at least this Signal, 0–1. Null: any. Items without scores fail it. */
	minSignal: z.number().min(0).max(1).nullable(),
	/** The server's VAPID public key, base64url: a browser subscribes with it (applicationServerKey). */
	vapidPublicKey: z.string()
});
export type NotificationSettingsResponse = z.infer<typeof notificationSettingsResponse>;

/** PATCH /api/v1/me/notifications: unsent fields stay. */
export const notificationSettingsRequest = z
	.object({
		badge: z.boolean().optional(),
		onlyChosenSources: z.boolean().optional(),
		/** Null or 0: any Signal. */
		minSignal: z.number().min(0).max(1).nullable().optional()
	})
	.refine((patch) => Object.values(patch).some((value) => value !== undefined), {
		message: 'Send badge, onlyChosenSources or minSignal.'
	});
export type NotificationSettingsRequest = z.infer<typeof notificationSettingsRequest>;

/** A device that gets your push notifications. Its push address and keys stay on the server. */
export const pushDevice = z.object({
	id: z.string(),
	/** "Safari on iPhone": the browser said so when it registered. */
	label: z.string(),
	createdAt: z.iso.datetime(),
	/** The last push the push service took for it. Null: none yet. */
	lastUsedAt: z.iso.datetime().nullable()
});
export type PushDevice = z.infer<typeof pushDevice>;

/** GET /api/v1/me/notifications/devices: most recently registered first. */
export const pushDevicesResponse = z.object({ devices: z.array(pushDevice) });
export type PushDevicesResponse = z.infer<typeof pushDevicesResponse>;

/**
 * POST /api/v1/me/notifications/devices: a browser's PushSubscription (its toJSON()), subscribed
 * with `vapidPublicKey`. The same endpoint again updates its device.
 */
export const registerPushDeviceRequest = z.object({
	endpoint: z.url().max(2048),
	keys: z.object({
		p256dh: z.string().min(1).max(200),
		auth: z.string().min(1).max(100)
	}),
	label: z.string().max(100).optional()
});
export type RegisterPushDeviceRequest = z.infer<typeof registerPushDeviceRequest>;

export const pushDeviceResponse = z.object({ device: pushDevice });
export type PushDeviceResponse = z.infer<typeof pushDeviceResponse>;

/** POST /api/v1/me/notifications/test: to every device, or to one. */
export const pushTestRequest = z.object({ deviceId: z.string().optional() });
export type PushTestRequest = z.infer<typeof pushTestRequest>;

/** How a push went: devices that got it, devices removed (their subscription was over), failures. */
export const pushTestResponse = z.object({
	sent: z.number().int(),
	removed: z.number().int(),
	failed: z.number().int(),
	/**
	 * Each device's answer from its push service. `sent` means the push service took it (2xx): the
	 * browser shows it once the device is online. `reason` is what the service said, such as
	 * Apple's "BadJwtToken".
	 */
	results: z
		.array(
			z.object({
				deviceId: z.string(),
				label: z.string(),
				status: z.enum(['sent', 'gone', 'failed']),
				httpStatus: z.number().int().nullable(),
				reason: z.string().nullable()
			})
		)
		.default([])
});
export type PushTestResponse = z.infer<typeof pushTestResponse>;

/** An API token, without its secret. */
export const apiToken = z.object({
	id: z.string(),
	name: z.string(),
	/** The token's first characters, to tell tokens apart. */
	prefix: z.string(),
	scope: apiTokenScope,
	lastUsedAt: z.iso.datetime().nullable(),
	expiresAt: z.iso.datetime().nullable(),
	createdAt: z.iso.datetime()
});
export type ApiToken = z.infer<typeof apiToken>;

/** GET /api/v1/tokens: your API tokens, newest first. */
export const apiTokensResponse = z.object({ tokens: z.array(apiToken) });
export type ApiTokensResponse = z.infer<typeof apiTokensResponse>;

/** POST /api/v1/tokens. */
export const createApiTokenRequest = z.object({
	name: z.string().trim().min(1, 'Give the token a name.').max(100),
	scope: apiTokenScope
});
export type CreateApiTokenRequest = z.infer<typeof createApiTokenRequest>;

/** POST /api/v1/tokens: the new token. `secret` is shown this once and never again. */
export const createApiTokenResponse = z.object({ token: apiToken, secret: z.string() });
export type CreateApiTokenResponse = z.infer<typeof createApiTokenResponse>;

/** GET /api/v1/feeds/starred: whether your starred feed is on, and how many items it has. */
export const starredFeedResponse = z.object({
	feed: z
		.object({
			prefix: z.string(),
			lastUsedAt: z.iso.datetime().nullable(),
			createdAt: z.iso.datetime()
		})
		.nullable(),
	starredCount: z.number().int()
});
export type StarredFeedResponse = z.infer<typeof starredFeedResponse>;

/** POST /api/v1/feeds/starred: the feed's new address. The old one stops working at once. */
export const starredFeedRotateResponse = z.object({ url: z.string() });
export type StarredFeedRotateResponse = z.infer<typeof starredFeedRotateResponse>;

// Server-sent events (SI-558) --------------------------------------------------------------

/** GET /api/v1/events, event `items`: new items arrived in your stream. */
export const itemsEvent = z.object({ count: z.number().int() });
export type ItemsEvent = z.infer<typeof itemsEvent>;

/** GET /api/v1/openapi.json: this API as an OpenAPI 3.1 document. */
export const openApiResponse = z
	.object({ openapi: z.string(), paths: z.record(z.string(), z.unknown()) })
	.loose();
export type OpenApiResponse = z.infer<typeof openApiResponse>;
