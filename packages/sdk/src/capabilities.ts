/**
 * Everything the Hotaru API can do, one entry per route and method (SI-558). Each capability is
 * one method of the client, and the tests hold the three in step: a server route without an
 * entry, an entry without a route, or an entry without a client method fails them. The server
 * checks a request's scope here, and the OpenAPI document is made from this list.
 */
import type { z } from 'zod';
import * as s from './schemas.ts';

/**
 * Who may call a capability: a token scope (`scopeAllows` says which scope includes which), or
 * `session`, for a logged-in browser only, never for a token: managing tokens and the starred
 * feed's secret.
 */
export type CapabilityScope = s.ApiTokenScope | 'session';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Capability {
	/** The client method that calls it. */
	readonly id: string;
	readonly method: HttpMethod;
	/** The path, with parameters in braces as in OpenAPI: /api/v1/items/{id}. */
	readonly path: string;
	readonly scope: CapabilityScope;
	/**
	 * Fetches from other sites, calls a model or starts work: counted against the tighter of the
	 * two per-user rate limits (SI-563, docs/api.md#rate-limits).
	 */
	readonly expensive?: boolean;
	/** Only for admins, in a logged-in browser (scope `session`): the admin screen (SI-563). */
	readonly admin?: boolean;
	/** One line for people, used as the OpenAPI summary. */
	readonly summary: string;
	/** Group in the OpenAPI document. */
	readonly tag: string;
	readonly query?: z.ZodType;
	/** A JSON body, or `text` for a text body (OPML). */
	readonly body?: z.ZodType | { text: string };
	/**
	 * What a success answers: a JSON schema, `text` with its media type, `events` for
	 * server-sent events, or null for no body (204).
	 */
	readonly response: z.ZodType | { text: string } | { events: Record<string, z.ZodType> } | null;
	/** The success status, 200 unless said. */
	readonly status?: number;
}

const read = 'read' as const;
const cron = 'cron' as const;
const subscribe = 'subscribe' as const;
const write = 'write' as const;
const session = 'session' as const;

export const capabilities = [
	// Server and account
	{
		id: 'health',
		method: 'GET',
		path: '/health',
		scope: read,
		tag: 'Server',
		summary: 'Server and database status (no login needed; 503 when unhealthy)',
		response: s.healthResponse
	},
	{
		id: 'openApi',
		method: 'GET',
		path: '/api/v1/openapi.json',
		scope: read,
		tag: 'Server',
		summary: 'This API as an OpenAPI 3.1 document',
		response: s.openApiResponse
	},
	{
		id: 'me',
		method: 'GET',
		path: '/api/v1/me',
		scope: read,
		tag: 'Account',
		summary: 'The user behind the session or token',
		response: s.meResponse
	},
	{
		id: 'preferences',
		method: 'GET',
		path: '/api/v1/me/preferences',
		scope: read,
		tag: 'Account',
		summary: 'Reading preferences: when items count as read, YouTube, date format',
		response: s.readingPreferencesResponse
	},
	{
		id: 'updatePreferences',
		method: 'PATCH',
		path: '/api/v1/me/preferences',
		scope: write,
		tag: 'Account',
		summary: 'Changes reading preferences',
		body: s.readingPreferencesRequest,
		response: s.readingPreferencesResponse
	},
	{
		id: 'notificationSettings',
		method: 'GET',
		path: '/api/v1/me/notifications',
		scope: read,
		tag: 'Account',
		summary: 'App badge and push notification settings, with the server’s VAPID public key',
		response: s.notificationSettingsResponse
	},
	{
		id: 'updateNotificationSettings',
		method: 'PATCH',
		path: '/api/v1/me/notifications',
		scope: write,
		tag: 'Account',
		summary: 'Changes the app badge and push notification settings',
		body: s.notificationSettingsRequest,
		response: s.notificationSettingsResponse
	},
	{
		id: 'pushDevices',
		method: 'GET',
		path: '/api/v1/me/notifications/devices',
		scope: read,
		tag: 'Account',
		summary: 'The devices that get your push notifications',
		response: s.pushDevicesResponse
	},
	{
		id: 'registerPushDevice',
		method: 'POST',
		path: '/api/v1/me/notifications/devices',
		scope: write,
		tag: 'Account',
		summary: 'Registers a browser’s push subscription, or updates it',
		body: s.registerPushDeviceRequest,
		response: s.pushDeviceResponse,
		status: 201
	},
	{
		id: 'removePushDevice',
		method: 'DELETE',
		path: '/api/v1/me/notifications/devices/{id}',
		scope: write,
		tag: 'Account',
		summary: 'Stops push notifications to a device',
		response: null,
		status: 204
	},
	{
		id: 'testPush',
		method: 'POST',
		path: '/api/v1/me/notifications/test',
		scope: write,
		expensive: true,
		tag: 'Account',
		summary: 'Sends a test notification to your devices, or one of them',
		body: s.pushTestRequest,
		response: s.pushTestResponse
	},
	{
		id: 'apiTokens',
		method: 'GET',
		path: '/api/v1/tokens',
		scope: session,
		tag: 'Account',
		summary: 'Your API tokens, without their secrets',
		response: s.apiTokensResponse
	},
	{
		id: 'createApiToken',
		method: 'POST',
		path: '/api/v1/tokens',
		scope: session,
		tag: 'Account',
		summary: 'Creates an API token; its secret is returned once',
		body: s.createApiTokenRequest,
		response: s.createApiTokenResponse,
		status: 201
	},
	{
		id: 'revokeApiToken',
		method: 'DELETE',
		path: '/api/v1/tokens/{id}',
		scope: session,
		tag: 'Account',
		summary: 'Revokes an API token at once',
		response: null,
		status: 204
	},
	{
		id: 'starredFeed',
		method: 'GET',
		path: '/api/v1/feeds/starred',
		scope: read,
		tag: 'Account',
		summary: 'Whether the starred feed is on',
		response: s.starredFeedResponse
	},
	{
		id: 'rotateStarredFeed',
		method: 'POST',
		path: '/api/v1/feeds/starred',
		scope: session,
		tag: 'Account',
		summary: 'Turns the starred feed on, or gives it a new address',
		response: s.starredFeedRotateResponse
	},
	{
		id: 'disableStarredFeed',
		method: 'DELETE',
		path: '/api/v1/feeds/starred',
		scope: session,
		tag: 'Account',
		summary: 'Turns the starred feed off',
		response: null,
		status: 204
	},

	// Live updates
	{
		id: 'events',
		method: 'GET',
		path: '/api/v1/events',
		scope: read,
		tag: 'Live updates',
		summary: 'Server-sent events: new items in your stream',
		response: { events: { items: s.itemsEvent } }
	},
	{
		id: 'chatEvents',
		method: 'GET',
		path: '/api/v1/chat/events',
		scope: read,
		tag: 'Live updates',
		summary: 'Server-sent events: the whole chat after each change',
		response: { events: { chat: s.chatResponse } }
	},

	// Sources
	{
		id: 'exportOpml',
		method: 'GET',
		path: '/api/v1/opml',
		scope: read,
		tag: 'Sources',
		summary: 'All subscriptions as OPML, tags as folders',
		response: { text: 'text/x-opml' }
	},
	{
		id: 'importOpml',
		method: 'POST',
		path: '/api/v1/opml',
		scope: write,
		expensive: true,
		tag: 'Sources',
		summary: 'Imports an OPML file; the new feeds are fetched in the background',
		body: { text: 'text/x-opml' },
		response: s.importJobResponse,
		status: 202
	},
	{
		id: 'importJob',
		method: 'GET',
		path: '/api/v1/imports/{id}',
		scope: read,
		tag: 'Sources',
		summary: 'An OPML import and its first fetch',
		response: s.importJobResponse
	},
	{
		id: 'subscriptions',
		method: 'GET',
		path: '/api/v1/subscriptions',
		scope: read,
		tag: 'Sources',
		summary: 'Your subscriptions with status and schedule',
		response: s.subscriptionsResponse
	},
	{
		id: 'subscription',
		method: 'GET',
		path: '/api/v1/subscriptions/{id}',
		scope: read,
		tag: 'Sources',
		summary: 'One subscription',
		response: s.subscriptionResponse
	},
	{
		id: 'subscribe',
		method: 'POST',
		path: '/api/v1/subscriptions',
		scope: subscribe,
		expensive: true,
		tag: 'Sources',
		summary: 'Follows a feed; a new source is fetched once first',
		body: s.subscribeRequest,
		response: s.subscribeResponse,
		status: 201
	},
	{
		id: 'updateSubscription',
		method: 'PATCH',
		path: '/api/v1/subscriptions/{id}',
		scope: write,
		tag: 'Sources',
		summary: 'Renames, pauses, retags or weighs a subscription',
		body: s.subscriptionPatchRequest,
		response: s.subscriptionResponse
	},
	{
		id: 'unsubscribe',
		method: 'DELETE',
		path: '/api/v1/subscriptions/{id}',
		scope: write,
		tag: 'Sources',
		summary: 'Stops following a source; starred items stay',
		response: null,
		status: 204
	},
	{
		id: 'unsubscribeDead',
		method: 'POST',
		path: '/api/v1/subscriptions/unsubscribe-dead',
		scope: write,
		tag: 'Sources',
		summary: 'Stops following those of the given sources that are dead',
		body: s.unsubscribeDeadRequest,
		response: s.unsubscribeDeadResponse
	},
	{
		id: 'discover',
		method: 'POST',
		path: '/api/v1/sources/discover',
		scope: subscribe,
		expensive: true,
		tag: 'Sources',
		summary: 'The feeds at the address of a site or feed',
		body: s.discoverRequest,
		response: s.discoverResponse
	},
	{
		id: 'previewSource',
		method: 'POST',
		path: '/api/v1/sources/preview',
		scope: subscribe,
		expensive: true,
		tag: 'Sources',
		summary: 'What a JSON API with a field mapping, or a web page with a recipe, would bring',
		body: s.sourcePreviewRequest,
		response: s.sourcePreviewResponse
	},
	{
		id: 'suggestRecipe',
		method: 'POST',
		path: '/api/v1/sources/recipe',
		scope: write,
		expensive: true,
		tag: 'Sources',
		summary: 'Proposes a recipe for a web page without a feed (paid)',
		body: s.suggestRecipeRequest,
		response: s.suggestRecipeResponse
	},
	{
		id: 'setRecipe',
		method: 'PUT',
		path: '/api/v1/subscriptions/{id}/recipe',
		scope: write,
		expensive: true,
		tag: 'Sources',
		summary: 'Gives a web page you follow a new recipe, and fetches it',
		body: s.setRecipeRequest,
		response: s.setRecipeResponse
	},
	{
		id: 'refreshSource',
		method: 'POST',
		path: '/api/v1/sources/{id}/refresh',
		scope: cron,
		expensive: true,
		tag: 'Sources',
		summary: 'Fetches a source you follow right away',
		response: s.refreshResponse
	},

	// Stream and items
	{
		id: 'stream',
		method: 'GET',
		path: '/api/v1/stream',
		scope: read,
		tag: 'Stream',
		summary: 'A page of the stream, newest first or ranked',
		response: s.streamResponse
	},
	{
		id: 'newItems',
		method: 'GET',
		path: '/api/v1/stream/new',
		scope: read,
		tag: 'Stream',
		summary: 'How many items arrived since a time',
		response: s.newItemsResponse
	},
	{
		id: 'markAllRead',
		method: 'POST',
		path: '/api/v1/stream/read',
		scope: write,
		tag: 'Stream',
		summary: 'Marks every item up to a cursor read',
		body: s.markAllReadRequest,
		response: s.updatedResponse
	},
	{
		id: 'markRead',
		method: 'POST',
		path: '/api/v1/items/read',
		scope: write,
		tag: 'Stream',
		summary: 'Marks up to 500 items read or unread',
		body: s.markItemsReadRequest,
		response: s.updatedResponse
	},
	{
		id: 'addLink',
		method: 'POST',
		path: '/api/v1/items',
		scope: write,
		expensive: true,
		tag: 'Stream',
		summary: 'Adds a link to your stream by hand; it goes through the pipeline',
		body: s.addLinkRequest,
		response: s.addLinkResponse,
		status: 201
	},
	{
		id: 'item',
		method: 'GET',
		path: '/api/v1/items/{id}',
		scope: read,
		tag: 'Stream',
		summary: 'One item with its full content',
		response: s.itemResponse
	},
	{
		id: 'updateItem',
		method: 'PATCH',
		path: '/api/v1/items/{id}',
		scope: write,
		tag: 'Stream',
		summary: 'Marks an item read, stars it, votes or labels it',
		body: s.itemPatchRequest,
		response: s.updatedResponse
	},
	{
		id: 'transcript',
		method: 'GET',
		path: '/api/v1/items/{id}/transcript',
		scope: read,
		tag: 'Stream',
		summary: 'A video’s transcript',
		response: s.transcriptResponse
	},
	{
		id: 'loadFullArticle',
		method: 'POST',
		path: '/api/v1/items/{id}/full-article',
		scope: write,
		expensive: true,
		tag: 'Stream',
		summary: 'Replaces the teaser with the full article from its page',
		response: s.itemResponse
	},
	{
		id: 'researchItem',
		method: 'POST',
		path: '/api/v1/items/{id}/research',
		scope: write,
		expensive: true,
		tag: 'Stream',
		summary: 'Checks the item’s claims against its story (paid)',
		response: s.itemResponse
	},
	{
		id: 'rerunPipeline',
		method: 'POST',
		path: '/api/v1/items/{id}/pipeline',
		scope: cron,
		expensive: true,
		tag: 'Pipeline',
		summary: 'Runs the AI pipeline for an item again',
		response: s.pipelineRerunResponse,
		status: 202
	},
	{
		id: 'search',
		method: 'GET',
		path: '/api/v1/search',
		scope: read,
		tag: 'Stream',
		summary: 'Full-text search across your items',
		query: s.searchQuery,
		response: s.searchResponse
	},
	{
		id: 'labels',
		method: 'GET',
		path: '/api/v1/labels',
		scope: read,
		tag: 'Feedback',
		summary: 'Your labeled items where the AI disagrees',
		response: s.labelsResponse
	},

	// Stories
	{
		id: 'stories',
		method: 'GET',
		path: '/api/v1/stories',
		scope: read,
		tag: 'Stories',
		summary: 'Followed stories and the week’s stories',
		response: s.storiesResponse
	},
	{
		id: 'story',
		method: 'GET',
		path: '/api/v1/stories/{id}',
		scope: read,
		tag: 'Stories',
		summary: 'A story’s items, oldest first',
		response: s.storyResponse
	},
	{
		id: 'updateStory',
		method: 'PATCH',
		path: '/api/v1/stories/{id}',
		scope: write,
		tag: 'Stories',
		summary: 'Follows a story, stops, or marks it seen',
		body: s.storyPatchRequest,
		response: s.storyPatchResponse
	},

	// Tags, keywords, topics
	{
		id: 'tags',
		method: 'GET',
		path: '/api/v1/tags',
		scope: read,
		tag: 'Tags and keywords',
		summary: 'Your tags with their source counts',
		response: s.tagsResponse
	},
	{
		id: 'tag',
		method: 'GET',
		path: '/api/v1/tags/{id}',
		scope: read,
		tag: 'Tags and keywords',
		summary: 'One tag',
		response: s.tagResponse
	},
	{
		id: 'createTag',
		method: 'POST',
		path: '/api/v1/tags',
		scope: write,
		tag: 'Tags and keywords',
		summary: 'Creates a tag on some of your sources',
		body: s.createTagRequest,
		response: s.tagResponse,
		status: 201
	},
	{
		id: 'renameTag',
		method: 'PATCH',
		path: '/api/v1/tags/{id}',
		scope: write,
		tag: 'Tags and keywords',
		summary: 'Renames a tag, or merges it into one with that name',
		body: s.renameTagRequest,
		response: s.tagResponse
	},
	{
		id: 'deleteTag',
		method: 'DELETE',
		path: '/api/v1/tags/{id}',
		scope: write,
		tag: 'Tags and keywords',
		summary: 'Removes a tag from all your sources',
		response: null,
		status: 204
	},
	{
		id: 'mergeTags',
		method: 'POST',
		path: '/api/v1/tags/merge',
		scope: write,
		tag: 'Tags and keywords',
		summary: 'Merges tags into one',
		body: s.mergeTagsRequest,
		response: s.tagResponse
	},
	{
		id: 'keywords',
		method: 'GET',
		path: '/api/v1/keywords',
		scope: read,
		tag: 'Tags and keywords',
		summary: 'Your keywords with weights and item counts',
		response: s.keywordsResponse
	},
	{
		id: 'keyword',
		method: 'GET',
		path: '/api/v1/keywords/{id}',
		scope: read,
		tag: 'Tags and keywords',
		summary: 'One keyword',
		response: s.keywordResponse
	},
	{
		id: 'createKeyword',
		method: 'POST',
		path: '/api/v1/keywords',
		scope: write,
		tag: 'Tags and keywords',
		summary: 'Adds a keyword with a weight',
		body: s.createKeywordRequest,
		response: s.keywordResponse,
		status: 201
	},
	{
		id: 'updateKeyword',
		method: 'PATCH',
		path: '/api/v1/keywords/{id}',
		scope: write,
		tag: 'Tags and keywords',
		summary: 'Renames, weighs or pauses a keyword',
		body: s.keywordPatchRequest,
		response: s.keywordResponse
	},
	{
		id: 'deleteKeyword',
		method: 'DELETE',
		path: '/api/v1/keywords/{id}',
		scope: write,
		tag: 'Tags and keywords',
		summary: 'Removes a keyword from all your items',
		response: null,
		status: 204
	},
	{
		id: 'mergeKeywords',
		method: 'POST',
		path: '/api/v1/keywords/merge',
		scope: write,
		tag: 'Tags and keywords',
		summary: 'Merges keywords into one',
		body: s.mergeKeywordsRequest,
		response: s.keywordResponse
	},
	{
		id: 'topics',
		method: 'GET',
		path: '/api/v1/topics',
		scope: read,
		tag: 'Tags and keywords',
		summary: 'Your topics: the AI’s groups of your keywords',
		response: s.topicsResponse
	},
	{
		id: 'groupTopics',
		method: 'POST',
		path: '/api/v1/topics/group',
		scope: cron,
		expensive: true,
		tag: 'Tags and keywords',
		summary: 'Groups your keywords into topics (paid)',
		body: s.groupTopicsRequest,
		response: s.groupTopicsResponse
	},

	// Feedback loop
	{
		id: 'taste',
		method: 'GET',
		path: '/api/v1/taste',
		scope: read,
		tag: 'Feedback',
		summary: 'Taste reviews, proposals and the change log',
		response: s.tasteResponse
	},
	{
		id: 'runTasteReview',
		method: 'POST',
		path: '/api/v1/taste/review',
		scope: cron,
		expensive: true,
		tag: 'Feedback',
		summary: 'Reviews your feedback now',
		response: s.tasteReviewResponse
	},
	{
		id: 'decideTasteChange',
		method: 'POST',
		path: '/api/v1/taste/changes/{id}',
		scope: write,
		tag: 'Feedback',
		summary: 'Undoes, applies or dismisses a change',
		body: s.tasteChangeRequest,
		response: s.tasteChange
	},

	// Agent
	{
		id: 'chat',
		method: 'GET',
		path: '/api/v1/chat',
		scope: read,
		tag: 'Agent',
		summary: 'Your agent chat',
		response: s.chatResponse
	},
	{
		id: 'sendChat',
		method: 'POST',
		path: '/api/v1/chat',
		scope: write,
		expensive: true,
		tag: 'Agent',
		summary: 'Sends a message to the agent (paid)',
		body: s.chatMessageRequest,
		response: s.chatSendResponse,
		status: 202
	},
	{
		id: 'agentTools',
		method: 'GET',
		path: '/api/v1/agent/tools',
		scope: read,
		tag: 'Agent',
		summary: 'The agent’s tools',
		response: s.agentToolsResponse
	},
	{
		id: 'agentActions',
		method: 'GET',
		path: '/api/v1/agent/actions',
		scope: read,
		tag: 'Agent',
		summary: 'The agent’s changes, newest first',
		response: s.agentActionsResponse
	},
	{
		id: 'decideAgentAction',
		method: 'POST',
		path: '/api/v1/agent/actions/{id}',
		scope: write,
		tag: 'Agent',
		summary: 'Confirms, cancels or undoes an agent change',
		body: s.agentActionRequest,
		response: s.agentAction
	},

	// Views
	{
		id: 'resolveView',
		method: 'POST',
		path: '/api/v1/views/resolve',
		scope: read,
		tag: 'Views',
		summary: 'Fills a view spec with your data; changes nothing',
		body: s.viewResolveRequest,
		response: s.viewResolveResponse
	},
	{
		id: 'savedViews',
		method: 'GET',
		path: '/api/v1/views',
		scope: read,
		tag: 'Views',
		summary: 'Your pinned views',
		response: s.savedViewsResponse
	},
	{
		id: 'savedView',
		method: 'GET',
		path: '/api/v1/views/{id}',
		scope: read,
		tag: 'Views',
		summary: 'A pinned view with today’s data',
		response: s.savedViewDetailResponse
	},
	{
		id: 'saveView',
		method: 'POST',
		path: '/api/v1/views',
		scope: write,
		tag: 'Views',
		summary: 'Pins a view',
		body: s.saveViewRequest,
		response: s.savedViewResponse,
		status: 201
	},
	{
		id: 'updateView',
		method: 'PATCH',
		path: '/api/v1/views/{id}',
		scope: write,
		tag: 'Views',
		summary: 'Renames a pinned view or changes its spec',
		body: s.updateViewRequest,
		response: s.savedViewResponse
	},
	{
		id: 'deleteView',
		method: 'DELETE',
		path: '/api/v1/views/{id}',
		scope: write,
		tag: 'Views',
		summary: 'Unpins a view',
		response: null,
		status: 204
	},

	// Checks, filters, rules
	{
		id: 'checks',
		method: 'GET',
		path: '/api/v1/checks',
		scope: read,
		tag: 'Checks, filters and rules',
		summary: 'Your checks, in order',
		response: s.checksResponse
	},
	{
		id: 'check',
		method: 'GET',
		path: '/api/v1/checks/{id}',
		scope: read,
		tag: 'Checks, filters and rules',
		summary: 'One check',
		response: s.checkResponse
	},
	{
		id: 'createCheck',
		method: 'POST',
		path: '/api/v1/checks',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Adds a check',
		body: s.createCheckRequest,
		response: s.checkResponse,
		status: 201
	},
	{
		id: 'updateCheck',
		method: 'PATCH',
		path: '/api/v1/checks/{id}',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Changes a check',
		body: s.checkPatchRequest,
		response: s.checkResponse
	},
	{
		id: 'deleteCheck',
		method: 'DELETE',
		path: '/api/v1/checks/{id}',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Deletes a check',
		response: null,
		status: 204
	},
	{
		id: 'previewCheck',
		method: 'POST',
		path: '/api/v1/checks/preview',
		scope: write,
		expensive: true,
		tag: 'Checks, filters and rules',
		summary: 'Tries a draft check on your newest items (paid)',
		body: s.createCheckRequest,
		response: s.checkPreviewResponse
	},
	{
		id: 'filters',
		method: 'GET',
		path: '/api/v1/filters',
		scope: read,
		tag: 'Checks, filters and rules',
		summary: 'Your filter rules',
		response: s.filtersResponse
	},
	{
		id: 'filter',
		method: 'GET',
		path: '/api/v1/filters/{id}',
		scope: read,
		tag: 'Checks, filters and rules',
		summary: 'One filter rule',
		response: s.filterResponse
	},
	{
		id: 'createFilter',
		method: 'POST',
		path: '/api/v1/filters',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Adds a filter rule',
		body: s.createFilterRequest,
		response: s.filterResponse,
		status: 201
	},
	{
		id: 'updateFilter',
		method: 'PATCH',
		path: '/api/v1/filters/{id}',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Changes a filter rule',
		body: s.filterPatchRequest,
		response: s.filterResponse
	},
	{
		id: 'deleteFilter',
		method: 'DELETE',
		path: '/api/v1/filters/{id}',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Deletes a filter rule',
		response: null,
		status: 204
	},
	{
		id: 'previewFilter',
		method: 'POST',
		path: '/api/v1/filters/preview',
		scope: read,
		tag: 'Checks, filters and rules',
		summary: 'What a filter rule would mute; changes nothing',
		body: s.filterPreviewRequest,
		response: s.filterPreviewResponse
	},
	{
		id: 'actionRules',
		method: 'GET',
		path: '/api/v1/rules',
		scope: read,
		tag: 'Checks, filters and rules',
		summary: 'Your rules for new items',
		response: s.actionRulesResponse
	},
	{
		id: 'actionRule',
		method: 'GET',
		path: '/api/v1/rules/{id}',
		scope: read,
		tag: 'Checks, filters and rules',
		summary: 'One rule',
		response: s.actionRuleResponse
	},
	{
		id: 'createActionRule',
		method: 'POST',
		path: '/api/v1/rules',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Adds a rule',
		body: s.createActionRuleRequest,
		response: s.actionRuleResponse,
		status: 201
	},
	{
		id: 'updateActionRule',
		method: 'PATCH',
		path: '/api/v1/rules/{id}',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Changes a rule',
		body: s.actionRulePatchRequest,
		response: s.actionRuleResponse
	},
	{
		id: 'deleteActionRule',
		method: 'DELETE',
		path: '/api/v1/rules/{id}',
		scope: write,
		tag: 'Checks, filters and rules',
		summary: 'Deletes a rule',
		response: null,
		status: 204
	},
	{
		id: 'previewActionRule',
		method: 'POST',
		path: '/api/v1/rules/preview',
		scope: read,
		tag: 'Checks, filters and rules',
		summary: 'What a rule’s conditions match now; changes nothing',
		body: s.actionRulePreviewRequest,
		response: s.filterPreviewResponse
	},

	// Raindrop
	{
		id: 'raindrop',
		method: 'GET',
		path: '/api/v1/integrations/raindrop',
		scope: read,
		tag: 'Raindrop',
		summary: 'Your Raindrop connection',
		response: s.raindropConnectionResponse
	},
	{
		id: 'connectRaindrop',
		method: 'PUT',
		path: '/api/v1/integrations/raindrop',
		scope: write,
		expensive: true,
		tag: 'Raindrop',
		summary: 'Connects Raindrop with a token',
		body: s.raindropConnectRequest,
		response: s.raindropConnectionResponse
	},
	{
		id: 'updateRaindrop',
		method: 'PATCH',
		path: '/api/v1/integrations/raindrop',
		scope: write,
		tag: 'Raindrop',
		summary: 'Changes the default collection or asking first',
		body: s.raindropSettingsRequest,
		response: s.raindropConnectionResponse
	},
	{
		id: 'disconnectRaindrop',
		method: 'DELETE',
		path: '/api/v1/integrations/raindrop',
		scope: write,
		tag: 'Raindrop',
		summary: 'Forgets the Raindrop token',
		response: null,
		status: 204
	},
	{
		id: 'raindropChoices',
		method: 'GET',
		path: '/api/v1/integrations/raindrop/choices',
		scope: read,
		tag: 'Raindrop',
		summary: 'Raindrop collections and tags',
		response: s.raindropChoicesResponse
	},
	{
		id: 'raindropSave',
		method: 'GET',
		path: '/api/v1/items/{id}/raindrop',
		scope: read,
		tag: 'Raindrop',
		summary: 'Where an item was saved to Raindrop',
		response: s.raindropSaveResponse
	},
	{
		id: 'saveToRaindrop',
		method: 'POST',
		path: '/api/v1/items/{id}/raindrop',
		scope: write,
		expensive: true,
		tag: 'Raindrop',
		summary: 'Saves an item to Raindrop',
		body: s.raindropSaveRequest,
		response: s.raindropSaveResponse
	},

	// Readwise Reader and MyMind (SI-562)
	{
		id: 'readwise',
		method: 'GET',
		path: '/api/v1/integrations/readwise',
		scope: read,
		tag: 'Readwise Reader',
		summary: 'Your Readwise Reader connection and routing',
		response: s.forwardConnectionResponse
	},
	{
		id: 'connectReadwise',
		method: 'PUT',
		path: '/api/v1/integrations/readwise',
		scope: write,
		expensive: true,
		tag: 'Readwise Reader',
		summary: 'Connects Readwise Reader with an access token',
		body: s.readwiseConnectRequest,
		response: s.forwardConnectionResponse
	},
	{
		id: 'updateReadwise',
		method: 'PATCH',
		path: '/api/v1/integrations/readwise',
		scope: write,
		tag: 'Readwise Reader',
		summary: 'Changes the Readwise Reader routing and defaults',
		body: s.readwiseSettingsRequest,
		response: s.forwardConnectionResponse
	},
	{
		id: 'disconnectReadwise',
		method: 'DELETE',
		path: '/api/v1/integrations/readwise',
		scope: write,
		tag: 'Readwise Reader',
		summary: 'Forgets the Readwise token',
		response: null,
		status: 204
	},
	{
		id: 'readwiseSave',
		method: 'GET',
		path: '/api/v1/items/{id}/readwise',
		scope: read,
		tag: 'Readwise Reader',
		summary: 'Whether an item went to Readwise Reader',
		response: s.forwardSaveResponse
	},
	{
		id: 'sendToReadwise',
		method: 'POST',
		path: '/api/v1/items/{id}/readwise',
		scope: write,
		expensive: true,
		tag: 'Readwise Reader',
		summary: 'Sends an item to Readwise Reader',
		body: s.readwiseSendRequest,
		response: s.forwardSaveResponse
	},
	{
		id: 'mymind',
		method: 'GET',
		path: '/api/v1/integrations/mymind',
		scope: read,
		tag: 'MyMind',
		summary: 'Your MyMind connection and routing',
		response: s.forwardConnectionResponse
	},
	{
		id: 'connectMymind',
		method: 'PUT',
		path: '/api/v1/integrations/mymind',
		scope: write,
		expensive: true,
		tag: 'MyMind',
		summary: 'Connects MyMind with an access key',
		body: s.mymindConnectRequest,
		response: s.forwardConnectionResponse
	},
	{
		id: 'updateMymind',
		method: 'PATCH',
		path: '/api/v1/integrations/mymind',
		scope: write,
		tag: 'MyMind',
		summary: 'Changes the MyMind routing and defaults',
		body: s.mymindSettingsRequest,
		response: s.forwardConnectionResponse
	},
	{
		id: 'disconnectMymind',
		method: 'DELETE',
		path: '/api/v1/integrations/mymind',
		scope: write,
		tag: 'MyMind',
		summary: 'Forgets the MyMind access key',
		response: null,
		status: 204
	},
	{
		id: 'mymindSpaces',
		method: 'GET',
		path: '/api/v1/integrations/mymind/spaces',
		scope: read,
		tag: 'MyMind',
		summary: 'Your MyMind spaces',
		response: s.mymindSpacesResponse
	},
	{
		id: 'mymindSave',
		method: 'GET',
		path: '/api/v1/items/{id}/mymind',
		scope: read,
		tag: 'MyMind',
		summary: 'Whether an item went to MyMind',
		response: s.forwardSaveResponse
	},
	{
		id: 'sendToMymind',
		method: 'POST',
		path: '/api/v1/items/{id}/mymind',
		scope: write,
		expensive: true,
		tag: 'MyMind',
		summary: 'Sends an item to MyMind',
		body: s.mymindSendRequest,
		response: s.forwardSaveResponse
	},

	// Pipeline, costs, AI settings
	{
		id: 'pipeline',
		method: 'GET',
		path: '/api/v1/pipeline',
		scope: read,
		tag: 'Pipeline',
		summary: 'Your items in the AI pipeline and the stages',
		query: s.pipelineQuery,
		response: s.pipelineResponse
	},
	{
		id: 'setPipelineStages',
		method: 'PATCH',
		path: '/api/v1/pipeline/stages',
		scope: write,
		tag: 'Pipeline',
		summary: 'Turns stages on or off',
		body: s.pipelineStagesRequest,
		response: s.pipelineStagesResponse
	},
	{
		id: 'rerunPipelineAll',
		method: 'POST',
		path: '/api/v1/pipeline/rerun',
		scope: cron,
		expensive: true,
		tag: 'Pipeline',
		summary: 'Runs the AI pipeline again for every skipped or failed item',
		body: s.pipelineRerunAllRequest,
		response: s.pipelineRerunAllResponse,
		status: 202
	},
	{
		id: 'costs',
		method: 'GET',
		path: '/api/v1/costs',
		scope: read,
		tag: 'Pipeline',
		summary: 'Your AI spend and budget',
		response: s.costsResponse
	},
	{
		id: 'setAiBudget',
		method: 'PUT',
		path: '/api/v1/costs/budget',
		scope: write,
		tag: 'Pipeline',
		summary: 'Sets your monthly AI budget',
		body: s.aiBudgetRequest,
		response: s.costsResponse
	},
	{
		id: 'estimateCost',
		method: 'GET',
		path: '/api/v1/costs/estimate',
		scope: read,
		tag: 'Pipeline',
		summary: 'What running the paid stages over N items would cost',
		query: s.costEstimateQuery,
		response: s.costEstimateResponse
	},
	{
		id: 'gateSettings',
		method: 'GET',
		path: '/api/v1/gate',
		scope: read,
		tag: 'Pipeline',
		summary: 'Gate interests and threshold',
		response: s.gateSettingsResponse
	},
	{
		id: 'setGateSettings',
		method: 'PUT',
		path: '/api/v1/gate',
		scope: write,
		tag: 'Pipeline',
		summary: 'Changes the gate settings',
		body: s.gateSettingsRequest,
		response: s.gateSettingsResponse
	},
	{
		id: 'rankingSettings',
		method: 'GET',
		path: '/api/v1/ranking',
		scope: read,
		tag: 'Pipeline',
		summary: 'How much each part of the rank counts',
		response: s.rankingSettingsResponse
	},
	{
		id: 'setRankingSettings',
		method: 'PUT',
		path: '/api/v1/ranking',
		scope: write,
		tag: 'Pipeline',
		summary: 'Changes the ranking factors',
		body: s.rankingSettingsRequest,
		response: s.rankingSettingsResponse
	},
	{
		id: 'summarySettings',
		method: 'GET',
		path: '/api/v1/summaries',
		scope: read,
		tag: 'Pipeline',
		summary: 'The language summaries are written in',
		response: s.summarySettingsResponse
	},
	{
		id: 'setSummarySettings',
		method: 'PUT',
		path: '/api/v1/summaries',
		scope: write,
		tag: 'Pipeline',
		summary: 'Changes the summary language',
		body: s.summarySettingsRequest,
		response: s.summarySettingsResponse
	},
	{
		id: 'stats',
		method: 'GET',
		path: '/api/v1/stats',
		scope: read,
		tag: 'Stats',
		summary: 'Your last 30 days',
		response: s.statsResponse
	},
	// Your account's data, and the admin screen (SI-563)
	{
		id: 'exportAccount',
		method: 'GET',
		path: '/api/v1/me/export',
		scope: session,
		// Reads everything of the account at once.
		expensive: true,
		tag: 'Account',
		summary: 'Everything Hotaru keeps for you, as JSON, without secrets',
		response: s.accountExportResponse
	},
	{
		id: 'deleteAccount',
		method: 'DELETE',
		path: '/api/v1/me',
		scope: session,
		// Slows down guessing the password.
		expensive: true,
		tag: 'Account',
		summary: 'Deletes your account and everything it owns, at once',
		body: s.deleteAccountRequest,
		response: null,
		status: 204
	},
	{
		id: 'changePassword',
		method: 'POST',
		path: '/api/v1/me/password',
		scope: session,
		// Slows down guessing the current password.
		expensive: true,
		tag: 'Account',
		summary: 'Changes your password and signs out your other sessions',
		body: s.changePasswordRequest,
		response: null,
		status: 204
	},
	{
		id: 'adminAccounts',
		method: 'GET',
		path: '/api/v1/admin/accounts',
		scope: session,
		admin: true,
		tag: 'Admin',
		summary: 'Every account, with what it uses and its limits',
		response: s.adminAccountsResponse
	},
	{
		id: 'updateAdminAccount',
		method: 'PATCH',
		path: '/api/v1/admin/accounts/{id}',
		scope: session,
		admin: true,
		tag: 'Admin',
		summary: 'Suspends or reactivates an account, or sets its own limits',
		body: s.adminAccountPatchRequest,
		response: s.adminAccountResponse
	},
	{
		id: 'deleteAdminAccount',
		method: 'DELETE',
		path: '/api/v1/admin/accounts/{id}',
		scope: session,
		admin: true,
		tag: 'Admin',
		summary: 'Deletes an account and everything it owns',
		response: null,
		status: 204
	},
	{
		id: 'setDefaultQuotas',
		method: 'PUT',
		path: '/api/v1/admin/quotas',
		scope: session,
		admin: true,
		tag: 'Admin',
		summary: 'Changes the limits of accounts without their own',
		body: s.quotasRequest,
		response: s.quotasResponse
	},
	// Registration, invites and your own model key (SI-564)
	{
		id: 'registration',
		method: 'GET',
		path: '/api/v1/admin/registration',
		scope: session,
		admin: true,
		tag: 'Admin',
		summary: 'Who may register, and the invites',
		response: s.registrationResponse
	},
	{
		id: 'setRegistrationMode',
		method: 'PUT',
		path: '/api/v1/admin/registration',
		scope: session,
		admin: true,
		tag: 'Admin',
		summary: 'Closes registration, or opens it to people with an invite or to anyone',
		body: s.registrationRequest,
		response: s.registrationResponse
	},
	{
		id: 'createInvite',
		method: 'POST',
		path: '/api/v1/admin/invites',
		scope: session,
		admin: true,
		tag: 'Admin',
		summary:
			'Makes a single-use invite link, shown this once, and emails it to the invite’s address',
		body: s.createInviteRequest,
		response: s.createInviteResponse,
		status: 201
	},
	{
		id: 'revokeInvite',
		method: 'DELETE',
		path: '/api/v1/admin/invites/{id}',
		scope: session,
		admin: true,
		tag: 'Admin',
		summary: 'Revokes an invite that wasn’t used yet',
		response: null,
		status: 204
	},
	{
		id: 'modelKey',
		method: 'GET',
		path: '/api/v1/me/model-key',
		scope: session,
		tag: 'Costs',
		summary: 'Whether your AI calls use your own OpenRouter key (never the key itself)',
		response: s.modelKeyResponse
	},
	{
		id: 'setModelKey',
		method: 'PUT',
		path: '/api/v1/me/model-key',
		scope: session,
		// Asks OpenRouter whether the key works.
		expensive: true,
		tag: 'Costs',
		summary: 'Sets your own OpenRouter key: your AI calls use it from now on',
		body: s.modelKeyRequest,
		response: s.modelKeyResponse
	},
	{
		id: 'deleteModelKey',
		method: 'DELETE',
		path: '/api/v1/me/model-key',
		scope: session,
		tag: 'Costs',
		summary: 'Removes your own OpenRouter key: the instance’s key and budget apply again',
		response: null,
		status: 204
	}
] as const satisfies readonly Capability[];

export type CapabilityId = (typeof capabilities)[number]['id'];

/**
 * The scopes each token scope includes. `cron` and `subscribe` both include `read` but not each
 * other: a scheduled job can't follow feeds, the browser extension can't start paid work.
 * `write` includes them all.
 */
const INCLUDES: Record<s.ApiTokenScope, readonly s.ApiTokenScope[]> = {
	read: ['read'],
	cron: ['read', 'cron'],
	subscribe: ['read', 'subscribe'],
	write: ['read', 'cron', 'subscribe', 'write']
};

/** Whether a token of `tokenScope` may call a capability that needs `needed`. */
export function scopeAllows(tokenScope: s.ApiTokenScope, needed: CapabilityScope): boolean {
	return needed !== 'session' && INCLUDES[tokenScope].includes(needed);
}

const byRoute = new Map<string, Capability>(capabilities.map((c) => [`${c.method} ${c.path}`, c]));

/**
 * The capability of a request. `path` is a template with parameters in braces or a SvelteKit
 * route ID with brackets (/api/v1/items/[id]); both are understood.
 */
export function findCapability(method: string, path: string): Capability | undefined {
	const template = path.replace(/\[([^\]]+)\]/g, '{$1}');
	return byRoute.get(`${method.toUpperCase()} ${template}`);
}
