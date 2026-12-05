import type { z } from 'zod';
import { followEvents, type EventStreamOptions } from './events.ts';
import {
	accountExportResponse,
	adminAccountResponse,
	adminAccountsResponse,
	quotasResponse,
	registrationResponse,
	createInviteResponse,
	modelKeyResponse,
	type CreateInviteRequest,
	type RegistrationMode,
	type AdminAccountPatchRequest,
	type ChangePasswordRequest,
	type DeleteAccountRequest,
	type Quotas,
	apiTokensResponse,
	createApiTokenResponse,
	itemsEvent,
	openApiResponse,
	readingPreferencesResponse,
	notificationSettingsResponse,
	pushDeviceResponse,
	pushDevicesResponse,
	pushTestResponse,
	type NotificationSettingsRequest,
	type RegisterPushDeviceRequest,
	starredFeedResponse,
	starredFeedRotateResponse,
	type CreateApiTokenRequest,
	type ReadingPreferencesRequest,
	costEstimateResponse,
	costsResponse,
	addLinkResponse,
	discoverResponse,
	sourcePreviewResponse,
	suggestRecipeResponse,
	setRecipeResponse,
	gateSettingsResponse,
	rankingSettingsResponse,
	summarySettingsResponse,
	healthResponse,
	importJobResponse,
	itemResponse,
	keywordResponse,
	labelsResponse,
	tasteChange,
	tasteResponse,
	tasteReviewResponse,
	keywordsResponse,
	groupTopicsResponse,
	topicsResponse,
	meResponse,
	newItemsResponse,
	pipelineRerunResponse,
	pipelineRerunAllResponse,
	pipelineResponse,
	pipelineStagesResponse,
	raindropChoicesResponse,
	raindropConnectionResponse,
	raindropSaveResponse,
	forwardConnectionResponse,
	forwardSaveResponse,
	mymindSpacesResponse,
	refreshResponse,
	searchResponse,
	statsResponse,
	storiesResponse,
	storyPatchResponse,
	storyResponse,
	type StoryPatchRequest,
	type WebRecipe,
	streamResponse,
	unsubscribeDeadResponse,
	subscribeResponse,
	subscriptionResponse,
	subscriptionsResponse,
	tagResponse,
	tagsResponse,
	transcriptResponse,
	updatedResponse,
	chatResponse,
	chatSendResponse,
	agentAction,
	agentActionsResponse,
	agentToolsResponse,
	filterPreviewResponse,
	filterResponse,
	actionRuleResponse,
	actionRulesResponse,
	type ActionRulePatchRequest,
	type ActionRulePreviewRequest,
	type CreateActionRuleRequest,
	filtersResponse,
	checkPreviewResponse,
	checkResponse,
	checksResponse,
	type CheckPatchRequest,
	type CreateCheckRequest,
	savedViewDetailResponse,
	savedViewResponse,
	savedViewsResponse,
	viewResolveResponse,
	type AgentAction,
	type AiBudgetRequest,
	type CreateFilterRequest,
	type CreateKeywordRequest,
	type FilterPatchRequest,
	type FilterPreviewRequest,
	type CreateTagRequest,
	type KeywordPatchRequest,
	type GateSettingsRequest,
	type RankingSettingsRequest,
	type SummarySettingsRequest,
	type ItemPatchRequest,
	type PipelineStagesRequest,
	type PipelineRerunAllRequest,
	type RaindropSaveRequest,
	type RaindropSettingsRequest,
	type MymindSendRequest,
	type MymindSettingsRequest,
	type ReadwiseSendRequest,
	type ReadwiseSettingsRequest,
	type ScoreFilter,
	type StreamSort,
	type SubscribeRequest,
	type SourcePreviewRequest,
	type UnsubscribeDeadRequest,
	type SubscriptionPatchRequest
} from './schemas.ts';

/** The stream's filters besides the score bounds: a tag, a keyword or a topic (their ids). */
export interface StreamFilterOptions {
	tag?: string | null;
	keyword?: string | null;
	/** Only items with a keyword in this topic (SI-552). */
	topic?: string | null;
}

/** Score bounds as query parameters, 0–1 (SI-541). */
function setScoreFilter(query: URLSearchParams, filter: ScoreFilter) {
	if (filter.check) query.set('check', filter.check);
	for (const key of [
		'minSignal',
		'minFacts',
		'maxHype',
		'checkMin',
		'checkMax',
		'checkChoice'
	] as const) {
		const value = filter[key];
		if (value !== undefined) query.set(key, String(value));
	}
}

export interface ClientOptions {
	/** Base URL of the Hotaru server, for example https://hotaru.example.com */
	baseUrl: string;
	/** Personal API token (hotaru_…). Not needed for public endpoints such as /health. */
	token?: string;
	fetch?: typeof globalThis.fetch;
}

export class HotaruApiError extends Error {
	readonly status: number;
	/** The server's own explanation, for showing to a person. */
	readonly detail: string | undefined;
	/**
	 * The whole error body, when it was JSON. Some errors carry more than a message, such as the
	 * tag a rename collides with (409 `conflict`).
	 */
	readonly body: unknown;
	/** On 429 (a rate limit, SI-563): how many seconds to wait before trying again. */
	readonly retryAfterSeconds: number | undefined;
	constructor(
		status: number,
		message: string,
		detail?: string,
		body?: unknown,
		retryAfterSeconds?: number
	) {
		super(message);
		this.name = 'HotaruApiError';
		this.status = status;
		this.detail = detail;
		this.body = body;
		this.retryAfterSeconds = retryAfterSeconds;
	}
}

/** What client.search() takes. See searchQuery in schemas.ts for what each does. */
export interface SearchOptions {
	q: string;
	/** A source ID. */
	source?: string;
	type?: 'article' | 'video';
	/** Published at or after. */
	from?: Date | string;
	/** Published before. */
	to?: Date | string;
	starred?: boolean;
	read?: boolean;
	sort?: 'relevance' | 'newest';
	limit?: number;
	offset?: number;
}

/** A typed client for the Hotaru API. Every response is validated against its schema. */
export function createClient(options: ClientOptions) {
	const fetch = options.fetch ?? globalThis.fetch;
	const base = options.baseUrl.replace(/\/+$/, '');

	async function request(
		method: string,
		path: string,
		init: { body?: string; type?: string; keepalive?: boolean } = {}
	) {
		const headers: Record<string, string> = { accept: 'application/json' };
		if (options.token) headers.authorization = `Bearer ${options.token}`;
		// A POST without a declared type looks like a cross-site form to SvelteKit's CSRF check.
		const body = init.body ?? (method === 'GET' ? undefined : '{}');
		const type = init.type ?? (body === undefined ? undefined : 'application/json');
		if (type) headers['content-type'] = type;
		return fetch(`${base}${path}`, {
			method,
			headers,
			body,
			...(init.keepalive ? { keepalive: true } : {})
		});
	}

	async function expect(res: Response, method: string, path: string, okStatuses: number[]) {
		if (okStatuses.includes(res.status)) return res;
		const body: unknown = await res.json().catch(() => undefined);
		const message = (body as { message?: unknown } | undefined)?.message;
		const detail = typeof message === 'string' ? message : undefined;
		const retryAfter = Number(res.headers.get('retry-after'));
		throw new HotaruApiError(
			res.status,
			`${method} ${path} failed with HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
			detail,
			body,
			Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
		);
	}

	async function get<T extends z.ZodType>(path: string, schema: T, okStatuses = [200]) {
		const res = await expect(await request('GET', path), 'GET', path, okStatuses);
		return schema.parse(await res.json()) as z.infer<T>;
	}

	async function send<T extends z.ZodType>(
		method: string,
		path: string,
		body: unknown,
		schema: T,
		okStatuses = [200],
		keepalive = false
	) {
		const res = await expect(
			await request(method, path, { body: JSON.stringify(body), keepalive }),
			method,
			path,
			okStatuses
		);
		return schema.parse(await res.json()) as z.infer<T>;
	}

	async function remove(path: string) {
		await expect(await request('DELETE', path), 'DELETE', path, [204]);
	}

	const one = (collection: string, id: string) => `/api/v1/${collection}/${encodeURIComponent(id)}`;

	/** Follows a server-sent event stream until `options.signal` aborts. */
	function follow<E extends Record<string, z.ZodType>>(
		path: string,
		schemas: E,
		handlers: EventStreamOptions<E>
	) {
		const headers: Record<string, string> = {};
		if (options.token) headers.authorization = `Bearer ${options.token}`;
		return followEvents({ url: `${base}${path}`, headers, fetch }, schemas, handlers);
	}

	return {
		/** Server and database status. A 503 still returns a body, with status "error". */
		health: () => get('/health', healthResponse, [200, 503]),
		/** This API as an OpenAPI 3.1 document, made from the SDK's capability list. */
		openApi: () => get('/api/v1/openapi.json', openApiResponse),
		/** The user the token belongs to. Throws HotaruApiError 401 for a missing or wrong token. */
		me: () => get('/api/v1/me', meResponse),
		/** All subscriptions as an OPML file, tags as folders. */
		exportOpml: async () => {
			const path = '/api/v1/opml';
			return (await expect(await request('GET', path), 'GET', path, [200])).text();
		},
		/**
		 * Imports an OPML file (needs a write token). The subscriptions are saved at once; the
		 * new feeds are fetched in the background. Follow the progress with importJob().
		 * `fileName` is the file it came from, shown with the import.
		 */
		importOpml: async (
			opml: string,
			opts: { keepTags?: boolean; fetch?: boolean; fileName?: string } = {}
		) => {
			const query = new URLSearchParams();
			if (opts.keepTags === false) query.set('tags', 'false');
			if (opts.fetch === false) query.set('fetch', 'false');
			if (opts.fileName) query.set('name', opts.fileName);
			const path = `/api/v1/opml${query.size ? `?${query}` : ''}`;
			const res = await request('POST', path, { body: opml, type: 'text/x-opml' });
			return importJobResponse.parse(await (await expect(res, 'POST', path, [202])).json());
		},
		/** The user's subscriptions, with each source's status, last and next check, and interval. */
		subscriptions: () => get('/api/v1/subscriptions', subscriptionsResponse),
		/**
		 * The feeds at the address of a site or feed (needs a write token: the server fetches it).
		 * A page gives the feeds it links to. Throws HotaruApiError 422 when there is none.
		 */
		discover: (url: string) => send('POST', '/api/v1/sources/discover', { url }, discoverResponse),
		/**
		 * What a JSON API with a field mapping would bring, without following it (needs a
		 * subscribe token). Throws HotaruApiError 422 when the API fails or the mapping finds nothing.
		 */
		previewSource: (input: SourcePreviewRequest) =>
			send('POST', '/api/v1/sources/preview', input, sourcePreviewResponse),
		/**
		 * Proposes a recipe for a web page without a feed, with an AI model (needs a write token;
		 * paid, about $0.003). Nothing is followed. Throws HotaruApiError 403 without the right to use AI (no admin, no key of your own), 402 over the monthly AI
		 * budget, 422 when the page fails, 429 after too many recipes in 24 hours.
		 */
		suggestRecipe: (url: string) =>
			send('POST', '/api/v1/sources/recipe', { url }, suggestRecipeResponse),
		/**
		 * Gives a web page you follow a new recipe, for you alone (SI-572), and fetches it with
		 * the recipe (needs a write token). The subscription keeps its id; its source may change.
		 * Throws HotaruApiError 422 for a recipe that won't do or one you follow the page with
		 * already, 404 for a subscription that isn't yours or isn't a web page.
		 */
		setRecipe: (id: string, recipe: WebRecipe) =>
			send(
				'PUT',
				`/api/v1/subscriptions/${encodeURIComponent(id)}/recipe`,
				{ recipe },
				setRecipeResponse
			),
		/**
		 * Follows a feed (needs a write token). A new source is fetched once right away; if that
		 * fails, nothing is kept and it throws HotaruApiError 422 with the reason.
		 */
		subscribe: (input: SubscribeRequest) =>
			send('POST', '/api/v1/subscriptions', input, subscribeResponse, [200, 201]),
		/**
		 * Renames, pauses, retags or weighs a subscription (needs a write token). Unsent fields
		 * stay.
		 */
		updateSubscription: (id: string, patch: SubscriptionPatchRequest) =>
			send(
				'PATCH',
				`/api/v1/subscriptions/${encodeURIComponent(id)}`,
				patch,
				subscriptionResponse
			).then((r) => r.subscription),
		/** Stops following a source (needs a write token). Starred items stay. */
		unsubscribe: async (id: string) => {
			const path = `/api/v1/subscriptions/${encodeURIComponent(id)}`;
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/**
		 * Stops following those of these sources that are dead (needs a write token), as the stats
		 * dashboard's clean-up does. Starred items stay. Returns the titles of the ones removed.
		 */
		unsubscribeDead: (subscriptionIds: UnsubscribeDeadRequest['subscriptionIds']) =>
			send(
				'POST',
				'/api/v1/subscriptions/unsubscribe-dead',
				{ subscriptionIds },
				unsubscribeDeadResponse
			).then((r) => r.removed),
		/** Your last 30 days: sources, reading, topics, fetches, the pipeline and AI spend (SI-555). */
		stats: () => get('/api/v1/stats', statsResponse),
		/** The stories you follow, and the week's stories of two sources or more by day (SI-553). */
		stories: () => get('/api/v1/stories', storiesResponse),
		/** A story's items you can see, oldest first, and their sources (SI-553). 404: none. */
		story: (id: string) => get(`/api/v1/stories/${encodeURIComponent(id)}`, storyResponse),
		/**
		 * Follows a story or stops (`following`), or says you looked at it (`seen`), so its updates
		 * so far aren't new (needs a write token). Returns whether you follow it.
		 */
		updateStory: (id: string, patch: StoryPatchRequest) =>
			send('PATCH', `/api/v1/stories/${encodeURIComponent(id)}`, patch, storyPatchResponse).then(
				(r) => r.following
			),
		/** Fetches a source the user follows right away (needs a write token). 404 if they don't. */
		refreshSource: async (sourceId: string) => {
			const path = `/api/v1/sources/${encodeURIComponent(sourceId)}/refresh`;
			const res = await expect(await request('POST', path), 'POST', path, [200]);
			return refreshResponse.parse(await res.json());
		},
		/** Your tags by name, each with how many of your sources carry it. */
		tags: () => get('/api/v1/tags', tagsResponse).then((r) => r.tags),
		/**
		 * Creates a tag on some of your sources (needs a write token). A tag exists only while a
		 * source carries it, so at least one is needed. HotaruApiError 409: the name is taken.
		 */
		createTag: (input: CreateTagRequest) =>
			send('POST', '/api/v1/tags', input, tagResponse, [201]).then((r) => r.tag),
		/**
		 * Renames a tag (needs a write token). When another tag has the name (in any case), it
		 * throws HotaruApiError 409, unless `merge` is true: then the two become one.
		 */
		renameTag: (id: string, name: string, opts: { merge?: boolean } = {}) =>
			send(
				'PATCH',
				`/api/v1/tags/${encodeURIComponent(id)}`,
				{ name, merge: opts.merge },
				tagResponse
			).then((r) => r.tag),
		/** Merges tags into one called `name` (needs a write token). Their sources keep it. */
		mergeTags: (tagIds: string[], name: string) =>
			send('POST', '/api/v1/tags/merge', { tagIds, name }, tagResponse).then((r) => r.tag),
		/** Deletes a tag from all your sources (needs a write token). The sources stay. */
		deleteTag: async (id: string) => {
			const path = `/api/v1/tags/${encodeURIComponent(id)}`;
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/**
		 * Your keywords by name (SI-537), each with its weight and how many items have it. `query`
		 * keeps those whose name contains it.
		 */
		keywords: (query?: string) =>
			get(
				`/api/v1/keywords${query ? `?${new URLSearchParams({ q: query })}` : ''}`,
				keywordsResponse
			).then((r) => r.keywords),
		/** Adds a keyword with a weight before any item has it (needs a write token). 409: taken. */
		createKeyword: (input: CreateKeywordRequest) =>
			send('POST', '/api/v1/keywords', input, keywordResponse, [201]).then((r) => r.keyword),
		/**
		 * Renames, weighs (−100 … +100) or pauses a keyword (needs a write token). A name another
		 * keyword has throws HotaruApiError 409, unless `merge` is true: then the two become one.
		 */
		updateKeyword: (id: string, patch: KeywordPatchRequest) =>
			send('PATCH', `/api/v1/keywords/${encodeURIComponent(id)}`, patch, keywordResponse).then(
				(r) => r.keyword
			),
		/** Merges keywords into one called `name` (needs a write token). Their items keep it. */
		mergeKeywords: (keywordIds: string[], name: string) =>
			send('POST', '/api/v1/keywords/merge', { keywordIds, name }, keywordResponse).then(
				(r) => r.keyword
			),
		/**
		 * Your topics (SI-552): the AI's groups of your keywords, the most items first, and whether
		 * the keywords are due to be grouped.
		 */
		topics: () => get('/api/v1/topics', topicsResponse),
		/**
		 * Groups your keywords into topics with one AI call (needs a write token), and returns the
		 * topics. `ifDue`: only when the status says it's due, else nothing runs (`grouped` false).
		 * HotaruApiError 403 without the right to use AI, 402 over the monthly AI budget, 422 with too few keywords, 429 after 10
		 * groupings in 24 hours.
		 */
		groupTopics: (opts: { ifDue?: boolean } = {}) =>
			send('POST', '/api/v1/topics/group', opts, groupTopicsResponse),
		/** Deletes a keyword from all your items (needs a write token). */
		deleteKeyword: async (id: string) => {
			const path = `/api/v1/keywords/${encodeURIComponent(id)}`;
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/** An import started with importOpml(). Imports are kept until the server restarts. */
		importJob: (id: string) => get(`/api/v1/imports/${encodeURIComponent(id)}`, importJobResponse),
		/**
		 * A page of the stream, newest first. Pass the previous page's nextCursor for the next one.
		 * `unread` leaves read items out; `limit` is 1–100 (default 30); `tag` (a tag's id) keeps
		 * only the items of sources with that tag, `keyword` (a keyword's id) only the items with
		 * it, `topic` (a topic's id, SI-552) only the items with any of its keywords. `sort` orders for you, by your ranking, with each item's `rank` (SI-542), or by a
		 * score (most Signal, most Facts, least Hype first); `minSignal`, `minFacts` and `maxHype` (0–1) keep only items
		 * with scores in those bounds (SI-541). `starred` lists the starred items instead, most
		 * recently starred first, also from paused and unfollowed sources. `filtered` lists the
		 * items the AI gate filtered out of the stream, newest first.
		 */
		stream: (
			opts: {
				cursor?: string | null;
				unread?: boolean;
				starred?: boolean;
				filtered?: boolean;
				tag?: string | null;
				keyword?: string | null;
				topic?: string | null;
				sort?: StreamSort;
				limit?: number;
			} & ScoreFilter = {}
		) => {
			const query = new URLSearchParams();
			if (opts.cursor) query.set('cursor', opts.cursor);
			if (opts.unread) query.set('unread', 'true');
			if (opts.starred) query.set('starred', 'true');
			if (opts.filtered) query.set('filtered', 'true');
			if (opts.tag) query.set('tag', opts.tag);
			if (opts.keyword) query.set('keyword', opts.keyword);
			if (opts.topic) query.set('topic', opts.topic);
			if (opts.sort && opts.sort !== 'newest') query.set('sort', opts.sort);
			setScoreFilter(query, opts);
			if (opts.limit) query.set('limit', String(opts.limit));
			return get(`/api/v1/stream${query.size ? `?${query}` : ''}`, streamResponse);
		},
		/**
		 * How many items arrived in the stream after `since` (a Date or epoch milliseconds). With
		 * `tag`, only items of sources with that tag; with `keyword`, only items with it; with
		 * `topic`, only items with a keyword in it; with score bounds, only items in them.
		 */
		newItems: (since: Date | number, opts: StreamFilterOptions & ScoreFilter = {}) => {
			const query = new URLSearchParams({ since: new Date(since).toISOString() });
			if (opts.tag) query.set('tag', opts.tag);
			if (opts.keyword) query.set('keyword', opts.keyword);
			if (opts.topic) query.set('topic', opts.topic);
			setScoreFilter(query, opts);
			return get(`/api/v1/stream/new?${query}`, newItemsResponse);
		},
		/** One item with its full content. Throws HotaruApiError 404 if it isn't in the stream. */
		item: (id: string) => get(`/api/v1/items/${encodeURIComponent(id)}`, itemResponse),
		/**
		 * Adds the page at a link to your stream (needs a write token); it goes through the
		 * pipeline like a fetched item. A link added before isn't added again (`created: false`).
		 */
		addLink: (url: string) => send('POST', '/api/v1/items', { url }, addLinkResponse, [200, 201]),
		/**
		 * A video's transcript, as the AI stages read it. HotaruApiError 404: the item isn't in your
		 * stream, has no transcript, or it was removed after 90 days.
		 */
		transcript: (id: string) =>
			get(`/api/v1/items/${encodeURIComponent(id)}/transcript`, transcriptResponse),
		/**
		 * Replaces the item's teaser with the full article from its page, and returns the item.
		 * Throws HotaruApiError 422 with the reason when there's no article to load.
		 */
		loadFullArticle: (id: string) =>
			send('POST', `/api/v1/items/${encodeURIComponent(id)}/full-article`, {}, itemResponse),
		/**
		 * Checks the item's claims against its story's other items now (SI-551), and returns the
		 * item with its `claimCheck`. Takes up to a minute. HotaruApiError 402: over the AI budget; 403: no right to use AI.
		 */
		researchItem: (id: string) =>
			send('POST', `/api/v1/items/${encodeURIComponent(id)}/research`, {}, itemResponse),
		/** Marks an item read or unread, starred or not, or votes on it (needs a write token). */
		updateItem: (id: string, patch: ItemPatchRequest) =>
			send('PATCH', `/api/v1/items/${encodeURIComponent(id)}`, patch, updatedResponse),
		/**
		 * Your labeled items where the AI disagrees, most recently labeled first, and how often it
		 * agrees with you (SI-545). Page with `cursor: nextCursor`.
		 */
		labels: (options: { cursor?: string | null; limit?: number } = {}) => {
			const query = new URLSearchParams();
			if (options.cursor) query.set('cursor', options.cursor);
			if (options.limit) query.set('limit', String(options.limit));
			return get(`/api/v1/labels${query.size ? `?${query}` : ''}`, labelsResponse);
		},
		/**
		 * The feedback loop (SI-546): taste reviews, proposals, the change log and the agreement
		 * rate per week.
		 */
		taste: () => get('/api/v1/taste', tasteResponse),
		/** Reviews your feedback now, unless there's nothing new (needs a write token). */
		runTasteReview: () => send('POST', '/api/v1/taste/review', {}, tasteReviewResponse),
		/** Undo an applied change, apply or dismiss a proposal (needs a write token). */
		decideTasteChange: (id: string, action: 'undo' | 'apply' | 'dismiss') =>
			send('POST', `/api/v1/taste/changes/${encodeURIComponent(id)}`, { action }, tasteChange),
		/**
		 * Your agent chat (SI-547): the newest messages, whether the agent is answering and what it
		 * wrote so far. Live updates: GET /api/v1/chat/events (server-sent events).
		 */
		chat: () => get('/api/v1/chat', chatResponse),
		/**
		 * Sends a message to the agent (needs a write token). The answer comes later: ask chat()
		 * again. The same `requestId` sends it once. HotaruApiError 402: over the AI budget; 403: no right to use AI.
		 */
		sendChat: (text: string, requestId?: string, itemIds?: string[]) =>
			send('POST', '/api/v1/chat', { text, requestId, itemIds }, chatSendResponse, [202]),
		/** The agent's tools (SI-549), with what each does and whether it changes anything. */
		agentTools: () => get('/api/v1/agent/tools', agentToolsResponse).then((r) => r.tools),
		/** The agent's changes, newest first; `status: 'pending'` for those waiting for you. */
		agentActions: (status?: AgentAction['status']) =>
			get(`/api/v1/agent/actions${status ? `?status=${status}` : ''}`, agentActionsResponse).then(
				(r) => r.actions
			),
		/**
		 * Confirm or cancel a change the agent asked for, or undo one it made (needs a write token).
		 * HotaruApiError 409 when that's no longer possible.
		 */
		decideAgentAction: (id: string, action: 'confirm' | 'cancel' | 'undo') =>
			send('POST', `/api/v1/agent/actions/${encodeURIComponent(id)}`, { action }, agentAction),
		/**
		 * A view's spec with your items, stories and keywords filled in (SI-548). Changes nothing.
		 * HotaruApiError 422 for an invalid spec, with every problem.
		 */
		resolveView: (spec: unknown) =>
			send('POST', '/api/v1/views/resolve', { spec }, viewResolveResponse).then((r) => r.view),
		/** Your pinned views, newest first. */
		savedViews: () => get('/api/v1/views', savedViewsResponse).then((r) => r.views),
		/** A pinned view, with today's items in `resolved`. */
		savedView: (id: string) =>
			get(`/api/v1/views/${encodeURIComponent(id)}`, savedViewDetailResponse),
		/** Pins a view (needs a write token). The same spec again returns the one already pinned. */
		saveView: (spec: unknown, title?: string) =>
			send('POST', '/api/v1/views', { spec, title }, savedViewResponse, [201]).then((r) => r.view),
		/**
		 * Renames a pinned view or changes its spec (needs a write token). HotaruApiError 422 for an
		 * invalid spec, with every problem.
		 */
		updateView: (id: string, patch: { title?: string; spec?: unknown }) =>
			send('PATCH', `/api/v1/views/${encodeURIComponent(id)}`, patch, savedViewResponse).then(
				(r) => r.view
			),
		/** Unpins a view (needs a write token). */
		deleteView: async (id: string) => {
			const path = `/api/v1/views/${encodeURIComponent(id)}`;
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/** Your filter rules (SI-554), newest first, with how many items each mutes. */
		/** Your own checks (SI-567), in their order. */
		checks: () => get('/api/v1/checks', checksResponse).then((r) => r.checks),
		/** Adds a check (needs a write token). HotaruApiError 422 when it's invalid or one too many. */
		createCheck: (input: CreateCheckRequest) =>
			send('POST', '/api/v1/checks', input, checkResponse, [201]).then((r) => r.check),
		/** Changes a check. A change to what it asks drops its answers. */
		updateCheck: (id: string, patch: CheckPatchRequest) =>
			send('PATCH', `/api/v1/checks/${encodeURIComponent(id)}`, patch, checkResponse).then(
				(r) => r.check
			),
		deleteCheck: async (id: string) => {
			const path = `/api/v1/checks/${encodeURIComponent(id)}`;
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/**
		 * Asks jev a draft check about your 10 newest items, saving nothing (paid, about $0.0006).
		 * HotaruApiError 402 over the budget, 403 without the right to use AI, 422 invalid, 429 after 50 previews in 24 hours.
		 */
		previewCheck: (input: CreateCheckRequest) =>
			send('POST', '/api/v1/checks/preview', input, checkPreviewResponse),
		filters: () => get('/api/v1/filters', filtersResponse).then((r) => r.rules),
		/**
		 * Adds a filter rule (needs a write token). It mutes what it matches at once: out of the
		 * stream and the AI pipeline, still in search.
		 */
		createFilter: (input: CreateFilterRequest) =>
			send('POST', '/api/v1/filters', input, filterResponse, [201]).then((r) => r.rule),
		/** Renames, changes, pauses or resumes a rule, or sets its expiry (needs a write token). */
		updateFilter: (id: string, patch: FilterPatchRequest) =>
			send('PATCH', `/api/v1/filters/${encodeURIComponent(id)}`, patch, filterResponse).then(
				(r) => r.rule
			),
		/** Deletes a rule; its items come back (needs a write token). */
		deleteFilter: async (id: string) => {
			const path = `/api/v1/filters/${encodeURIComponent(id)}`;
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/** How many items a rule would mute, and the newest of them. Changes nothing. */
		previewFilter: (input: FilterPreviewRequest) =>
			send('POST', '/api/v1/filters/preview', input, filterPreviewResponse),
		/** Your rules, newest first: actions on new items, with how many items each ran on. */
		actionRules: () => get('/api/v1/rules', actionRulesResponse).then((r) => r.rules),
		/**
		 * Adds a rule (needs a write token). It runs on items that arrive from now on: marks them
		 * read, stars them, saves them to Raindrop. HotaruApiError 422 when it's invalid.
		 */
		createActionRule: (input: CreateActionRuleRequest) =>
			send('POST', '/api/v1/rules', input, actionRuleResponse, [201]).then((r) => r.rule),
		/** Renames, changes, pauses or resumes a rule (needs a write token). */
		updateActionRule: (id: string, patch: ActionRulePatchRequest) =>
			send('PATCH', `/api/v1/rules/${encodeURIComponent(id)}`, patch, actionRuleResponse).then(
				(r) => r.rule
			),
		/** Deletes a rule; items it ran on keep what it did (needs a write token). */
		deleteActionRule: async (id: string) => {
			const path = `/api/v1/rules/${encodeURIComponent(id)}`;
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/** How many of your items the conditions match now, and the newest. Changes nothing. */
		previewActionRule: (input: ActionRulePreviewRequest) =>
			send('POST', '/api/v1/rules/preview', input, filterPreviewResponse),
		/**
		 * Marks up to 500 items read, or unread with `read: false` (needs a write token).
		 * `keepalive` lets the request outlive a closing browser tab.
		 */
		markRead: (itemIds: string[], read = true, opts: { keepalive?: boolean } = {}) =>
			send('POST', '/api/v1/items/read', { itemIds, read }, updatedResponse, [200], opts.keepalive),
		/**
		 * Searches all of the user's items, best match first (or newest first with sort "newest").
		 * Results carry the title and a snippet of the text with the hits marked. Page with
		 * `offset: nextOffset`.
		 */
		search: (options: SearchOptions) => {
			const params = new URLSearchParams();
			for (const [key, value] of Object.entries(options)) {
				if (value === undefined || value === null || value === '') continue;
				params.set(key, value instanceof Date ? value.toISOString() : String(value));
			}
			return get(`/api/v1/search?${params}`, searchResponse);
		},
		/**
		 * Marks every item up to and including the cursor read (needs a write token); with `upTo`
		 * null, every unread item. With `arrivedBy` (a Date or epoch milliseconds), only items that
		 * arrived by then. With `tag`, only items of sources with that tag; with `keyword`, only
		 * items with it; with `topic`, only items with a keyword in it; with score bounds, only
		 * items in them.
		 */
		markAllRead: (
			upTo: string | null,
			arrivedBy?: Date | number,
			opts: StreamFilterOptions & ScoreFilter = {}
		) =>
			send(
				'POST',
				'/api/v1/stream/read',
				{
					upTo: upTo ?? undefined,
					arrivedBy: arrivedBy === undefined ? undefined : new Date(arrivedBy).toISOString(),
					tag: opts.tag ?? undefined,
					keyword: opts.keyword ?? undefined,
					topic: opts.topic ?? undefined,
					minSignal: opts.minSignal,
					minFacts: opts.minFacts,
					maxHype: opts.maxHype,
					check: opts.check,
					checkMin: opts.checkMin,
					checkMax: opts.checkMax,
					checkChoice: opts.checkChoice
				},
				updatedResponse
			),
		/** Your Raindrop connection: account, default collection, whether saving asks first. */
		raindrop: () => get('/api/v1/integrations/raindrop', raindropConnectionResponse),
		/**
		 * Connects Raindrop with a token (needs a write token). Throws HotaruApiError 422 when
		 * Raindrop rejects it.
		 */
		connectRaindrop: (token: string) =>
			send('PUT', '/api/v1/integrations/raindrop', { token }, raindropConnectionResponse),
		/** Changes the default collection or whether saving asks first (needs a write token). */
		updateRaindrop: (settings: RaindropSettingsRequest) =>
			send('PATCH', '/api/v1/integrations/raindrop', settings, raindropConnectionResponse),
		/** Forgets the Raindrop token (needs a write token). Saved items stay saved. */
		disconnectRaindrop: async () => {
			const path = '/api/v1/integrations/raindrop';
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/** The Raindrop collections and tags to save with. HotaruApiError 409: not connected. */
		raindropChoices: () => get('/api/v1/integrations/raindrop/choices', raindropChoicesResponse),
		/** Where an item was saved to Raindrop. `save` is null when it never was. */
		raindropSave: (itemId: string) =>
			get(`/api/v1/items/${encodeURIComponent(itemId)}/raindrop`, raindropSaveResponse),
		/**
		 * Saves an item to Raindrop, or updates its bookmark when saved before (needs a write
		 * token). Throws HotaruApiError 502 with the reason when Raindrop fails; passing failures
		 * are tried again by the server.
		 */
		saveToRaindrop: (itemId: string, input: RaindropSaveRequest = {}) =>
			send(
				'POST',
				`/api/v1/items/${encodeURIComponent(itemId)}/raindrop`,
				input,
				raindropSaveResponse
			),
		/** Your Readwise Reader connection and its routing (SI-562). */
		readwise: () => get('/api/v1/integrations/readwise', forwardConnectionResponse),
		/**
		 * Connects Readwise Reader with an access token (needs a write token). Throws
		 * HotaruApiError 422 when Readwise rejects it.
		 */
		connectReadwise: (token: string) =>
			send('PUT', '/api/v1/integrations/readwise', { token }, forwardConnectionResponse),
		/** Changes the Readwise routing, location or tags (needs a write token). */
		updateReadwise: (settings: ReadwiseSettingsRequest) =>
			send('PATCH', '/api/v1/integrations/readwise', settings, forwardConnectionResponse),
		/** Forgets the Readwise token (needs a write token). Sent items stay sent. */
		disconnectReadwise: async () => {
			const path = '/api/v1/integrations/readwise';
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/** Whether an item went to Readwise Reader. `save` is null when it never did. */
		readwiseSave: (itemId: string) =>
			get(`/api/v1/items/${encodeURIComponent(itemId)}/readwise`, forwardSaveResponse),
		/**
		 * Sends an item to Readwise Reader now, whatever the routing says (needs a write token).
		 * Throws HotaruApiError 502 with the reason when Readwise fails; passing failures are tried
		 * again by the server.
		 */
		sendToReadwise: (itemId: string, input: ReadwiseSendRequest = {}) =>
			send(
				'POST',
				`/api/v1/items/${encodeURIComponent(itemId)}/readwise`,
				input,
				forwardSaveResponse
			),
		/** Your MyMind connection and its routing (SI-562). */
		mymind: () => get('/api/v1/integrations/mymind', forwardConnectionResponse),
		/**
		 * Connects MyMind with an access key, its ID and secret (needs a write token). Throws
		 * HotaruApiError 422 when MyMind rejects it.
		 */
		connectMymind: (key: { keyId: string; secret: string }) =>
			send('PUT', '/api/v1/integrations/mymind', key, forwardConnectionResponse),
		/** Changes the MyMind routing, space or tags (needs a write token). */
		updateMymind: (settings: MymindSettingsRequest) =>
			send('PATCH', '/api/v1/integrations/mymind', settings, forwardConnectionResponse),
		/** Forgets the MyMind access key (needs a write token). Sent items stay sent. */
		disconnectMymind: async () => {
			const path = '/api/v1/integrations/mymind';
			await expect(await request('DELETE', path), 'DELETE', path, [204]);
		},
		/** Your MyMind spaces, to send items into. HotaruApiError 409: not connected. */
		mymindSpaces: () => get('/api/v1/integrations/mymind/spaces', mymindSpacesResponse),
		/** Whether an item went to MyMind. `save` is null when it never did. */
		mymindSave: (itemId: string) =>
			get(`/api/v1/items/${encodeURIComponent(itemId)}/mymind`, forwardSaveResponse),
		/**
		 * Sends an item to MyMind now, whatever the routing says (needs a write token). Throws
		 * HotaruApiError 502 with the reason when MyMind fails.
		 */
		sendToMymind: (itemId: string, input: MymindSendRequest = {}) =>
			send(
				'POST',
				`/api/v1/items/${encodeURIComponent(itemId)}/mymind`,
				input,
				forwardSaveResponse
			),
		/** Your items in the AI pipeline, with each stage's outcome, and the stages (SI-533). */
		pipeline: (query: { status?: string; limit?: number; before?: string } = {}) => {
			const params = new URLSearchParams();
			for (const [key, value] of Object.entries(query))
				if (value !== undefined) params.set(key, String(value));
			const qs = params.size ? `?${params}` : '';
			return get(`/api/v1/pipeline${qs}`, pipelineResponse);
		},
		/** Turns stages on or off for your items (needs a write token). */
		setPipelineStages: (stages: PipelineStagesRequest['stages']) =>
			send('PATCH', '/api/v1/pipeline/stages', { stages }, pipelineStagesResponse),
		/**
		 * Runs the pipeline for an item again, from the first stage (needs a write token).
		 * HotaruApiError 409: it is queued or running already.
		 */
		rerunPipeline: (itemId: string) =>
			send(
				'POST',
				`/api/v1/items/${encodeURIComponent(itemId)}/pipeline`,
				{},
				pipelineRerunResponse,
				[202]
			),
		/**
		 * Runs the pipeline again for every skipped or failed item of yours, from the first stage
		 * (needs a write token). `statuses` narrows what runs again; both by default. Says how many
		 * got queued.
		 */
		rerunPipelineAll: (statuses: PipelineRerunAllRequest['statuses'] = ['skipped', 'failed']) =>
			send('POST', '/api/v1/pipeline/rerun', { statuses }, pipelineRerunAllResponse, [202]),
		/** Your AI spend today, this month, by stage and by model, and your budget (SI-534). */
		costs: () => get('/api/v1/costs', costsResponse),
		/** Sets your monthly AI budget in US dollars (needs a write token). */
		setAiBudget: (budgetUsd: AiBudgetRequest['budgetUsd']) =>
			send('PUT', '/api/v1/costs/budget', { budgetUsd }, costsResponse),
		/** Your gate settings: interests and threshold (SI-539). */
		gateSettings: () => get('/api/v1/gate', gateSettingsResponse),
		/** Changes your gate settings (needs a write token). */
		setGateSettings: (settings: GateSettingsRequest) =>
			send('PUT', '/api/v1/gate', settings, gateSettingsResponse),
		/** How much each part of the For you rank counts (SI-542). */
		rankingSettings: () => get('/api/v1/ranking', rankingSettingsResponse),
		/** Changes your ranking factors or half-life (needs a write token). Counts at once. */
		setRankingSettings: (settings: RankingSettingsRequest) =>
			send('PUT', '/api/v1/ranking', settings, rankingSettingsResponse),
		/** Your summary settings (SI-536): the language summaries are written in. */
		summarySettings: () => get('/api/v1/summaries', summarySettingsResponse),
		/** Changes your summary language (needs a write token). */
		setSummarySettings: (settings: SummarySettingsRequest) =>
			send('PUT', '/api/v1/summaries', settings, summarySettingsResponse),
		/** What running your paid stages over `items` items would cost, from recent calls. */
		estimateCost: (items: number) =>
			get(`/api/v1/costs/estimate?items=${encodeURIComponent(items)}`, costEstimateResponse),

		// One of a kind, by ID. Each throws HotaruApiError 404 when it isn't yours.
		/** One subscription. */
		subscription: (id: string) =>
			get(one('subscriptions', id), subscriptionResponse).then((r) => r.subscription),
		/** One tag. */
		tag: (id: string) => get(one('tags', id), tagResponse).then((r) => r.tag),
		/** One keyword. */
		keyword: (id: string) => get(one('keywords', id), keywordResponse).then((r) => r.keyword),
		/** One check. */
		check: (id: string) => get(one('checks', id), checkResponse).then((r) => r.check),
		/** One filter rule. */
		filter: (id: string) => get(one('filters', id), filterResponse).then((r) => r.rule),
		/** One rule for new items. */
		actionRule: (id: string) => get(one('rules', id), actionRuleResponse).then((r) => r.rule),

		// Account (SI-558)
		/** Your reading preferences: when items count as read, YouTube, the date format. */
		preferences: () => get('/api/v1/me/preferences', readingPreferencesResponse),
		/** Changes reading preferences (needs a write token). Unsent ones stay. */
		updatePreferences: (patch: ReadingPreferencesRequest) =>
			send('PATCH', '/api/v1/me/preferences', patch, readingPreferencesResponse),
		/**
		 * Your app badge and push notification settings (SI-583), with the server's VAPID public key
		 * to subscribe a browser with.
		 */
		notificationSettings: () => get('/api/v1/me/notifications', notificationSettingsResponse),
		/** Changes them (needs a write token). Unsent ones stay; a minSignal of null means any. */
		updateNotificationSettings: (patch: NotificationSettingsRequest) =>
			send('PATCH', '/api/v1/me/notifications', patch, notificationSettingsResponse),
		/** The devices that get your push notifications, most recently registered first. */
		pushDevices: () =>
			get('/api/v1/me/notifications/devices', pushDevicesResponse).then((r) => r.devices),
		/**
		 * Registers a browser's push subscription (its toJSON()) for your pushes, or updates it
		 * (needs a write token). Throws HotaruApiError 422 for an address that isn't https.
		 */
		registerPushDevice: (input: RegisterPushDeviceRequest) =>
			send('POST', '/api/v1/me/notifications/devices', input, pushDeviceResponse, [201]).then(
				(r) => r.device
			),
		/** Stops push notifications to one of your devices (needs a write token). */
		removePushDevice: (id: string) =>
			remove(`/api/v1/me/notifications/devices/${encodeURIComponent(id)}`),
		/**
		 * Sends a test notification to every device of yours, or to one (needs a write token). Says
		 * how many got it, and how many were removed because their subscription was over.
		 */
		testPush: (deviceId?: string) =>
			send('POST', '/api/v1/me/notifications/test', deviceId ? { deviceId } : {}, pushTestResponse),
		/** Your API tokens, newest first. Only a logged-in browser may manage tokens. */
		apiTokens: () => get('/api/v1/tokens', apiTokensResponse).then((r) => r.tokens),
		/** Creates an API token. Its `secret` is returned this once. Browser session only. */
		createApiToken: (input: CreateApiTokenRequest) =>
			send('POST', '/api/v1/tokens', input, createApiTokenResponse, [201]),
		/** Revokes an API token at once. Browser session only. */
		revokeApiToken: (id: string) => remove(one('tokens', id)),
		/** Whether your starred feed is on, and how many starred items it has. */
		starredFeed: () => get('/api/v1/feeds/starred', starredFeedResponse),
		/**
		 * Turns the starred feed on, or gives it a new address (the old one stops working at once).
		 * Returns the address. Browser session only.
		 */
		rotateStarredFeed: () =>
			send('POST', '/api/v1/feeds/starred', {}, starredFeedRotateResponse).then((r) => r.url),
		/** Turns the starred feed off. Browser session only. */
		disableStarredFeed: () => remove('/api/v1/feeds/starred'),
		/** Everything Hotaru keeps for you, as JSON, without secrets (SI-563). Browser session only. */
		exportAccount: () => get('/api/v1/me/export', accountExportResponse),
		/**
		 * Deletes your account and everything it owns, at once. Needs your password. Browser session
		 * only. HotaruApiError 403: the password is wrong, or you're the last admin.
		 */
		deleteAccount: async (input: DeleteAccountRequest) => {
			await expect(
				await request('DELETE', '/api/v1/me', { body: JSON.stringify(input) }),
				'DELETE',
				'/api/v1/me',
				[204]
			);
		},
		/**
		 * Changes your password (SI-579). Your other sessions end; this one goes on. Browser session
		 * only. HotaruApiError 403: the current password is wrong; 400: the new one is too short.
		 */
		changePassword: async (input: ChangePasswordRequest) => {
			await expect(
				await request('POST', '/api/v1/me/password', { body: JSON.stringify(input) }),
				'POST',
				'/api/v1/me/password',
				[204]
			);
		},

		// The admin screen (SI-563): an admin's logged-in browser only; others get 403.
		/** Every account, with what it uses, and the default limits. */
		adminAccounts: () => get('/api/v1/admin/accounts', adminAccountsResponse),
		/** Suspends or reactivates an account, or sets its own limits (null: the default). */
		updateAdminAccount: (id: string, patch: AdminAccountPatchRequest) =>
			send('PATCH', one('admin/accounts', id), patch, adminAccountResponse).then((r) => r.account),
		/** Deletes an account and everything it owns. */
		deleteAdminAccount: (id: string) => remove(one('admin/accounts', id)),
		/** Changes the limits of accounts without their own. */
		setDefaultQuotas: (patch: Partial<Quotas>) =>
			send('PUT', '/api/v1/admin/quotas', patch, quotasResponse).then((r) => r.defaults),
		/** Who may register, the invites, and whether emails reach people (SI-564). */
		registration: () => get('/api/v1/admin/registration', registrationResponse),
		/** Closes registration (`off`), or opens it to people with an invite or to anyone. */
		setRegistrationMode: (mode: RegistrationMode) =>
			send('PUT', '/api/v1/admin/registration', { mode }, registrationResponse),
		/**
		 * Makes a single-use invite, valid for 14 days. The returned `url` is shown this once: pass it
		 * on. With `email`, only that address may use it, and the link is emailed there when the
		 * instance sends email (`emailed`, SI-575).
		 */
		createInvite: (input: CreateInviteRequest = {}) =>
			send('POST', '/api/v1/admin/invites', input, createInviteResponse, [201]),
		/** Revokes an invite that wasn't used yet. */
		revokeInvite: (id: string) => remove(one('admin/invites', id)),

		// Your own OpenRouter key (SI-564). Browser session only; the key never comes back.
		/** Whether your AI calls use your own key, and its last four characters. */
		modelKey: () => get('/api/v1/me/model-key', modelKeyResponse),
		/** Checks the key with OpenRouter and sets it. HotaruApiError 400: OpenRouter refused it. */
		setModelKey: (key: string) => send('PUT', '/api/v1/me/model-key', { key }, modelKeyResponse),
		/** Removes your key: the instance's key and your budget limit apply again. */
		deleteModelKey: () => remove('/api/v1/me/model-key'),

		// Live updates (server-sent events). Each runs until `signal` aborts and reconnects on its own.
		/**
		 * New items in your stream: `on.items` gets how many arrived. `onOpen` runs on every
		 * (re)connect, when events may have been missed: ask newItems() then.
		 */
		events: (options: EventStreamOptions<{ items: typeof itemsEvent }>) =>
			follow('/api/v1/events', { items: itemsEvent }, options),
		/** Your agent chat: `on.chat` gets all of it after each change. */
		chatEvents: (options: EventStreamOptions<{ chat: typeof chatResponse }>) =>
			follow('/api/v1/chat/events', { chat: chatResponse }, options)
	};
}

export type HotaruClient = ReturnType<typeof createClient>;
