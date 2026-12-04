// The models the agent chat calls (SI-547), through pi-ai's OpenRouter provider. pi-durable runs
// the chat's model turns itself, so they don't go through Hotaru's OpenRouter client; chat.ts
// records each turn in the cost ledger instead. docs/chat.md
import { createModels, type MutableModels } from '@earendil-works/pi-ai/models';
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter';
import { OPENROUTER_MODELS } from '@earendil-works/pi-ai/providers/openrouter.models';

/** The chat's model: Claude Haiku 5.5 (docs/chat.md). CHAT_MODEL overrides it. */
export const DEFAULT_CHAT_MODEL = 'anthropic/claude-haiku-5.5';

/** The provider of chats on the instance's key. */
export const SHARED_CHAT_PROVIDER = 'openrouter';
const OWN_KEY_PREFIX = 'openrouter-own-';

/**
 * The provider of a user's chat when they pay with their own OpenRouter key (SI-564): OpenRouter
 * again, under an ID of its own that resolves only that user's key. A conversation keeps its
 * provider, so a turn that resumes after a restart still goes out with the right key.
 */
export function ownKeyChatProvider(userId: string): string {
	return `${OWN_KEY_PREFIX}${userId}`;
}

/** Whether a chat's provider is one of a user's own keys. */
export const isOwnKeyProvider = (provider: string | undefined): boolean =>
	!!provider?.startsWith(OWN_KEY_PREFIX);

/**
 * The status with which OpenRouter refused a chat turn's key (SI-576), from pi-ai's error message:
 * 401 (revoked, not valid) or 402 (out of credit), else null. pi-ai keeps no status of its own;
 * its messages start with it ("401 User not found.", "402: {…}") or carry it after the provider's
 * name ("OpenRouter (401): …").
 */
export function refusedKeyStatus(errorMessage: string | undefined): 401 | 402 | null {
	const match = /^\s*\(?(401|402)\b|\((401|402)\)/.exec(errorMessage ?? '');
	const status = match?.[1] ?? match?.[2];
	return status ? (Number(status) as 401 | 402) : null;
}

export function chatModelId(env: NodeJS.ProcessEnv = process.env): string {
	return env.CHAT_MODEL?.trim() || DEFAULT_CHAT_MODEL;
}

/** Users' own keys, read when a turn needs one, so a new or removed key counts at once. */
export interface OwnChatKeys {
	/** The users with a key of their own. */
	users(): string[];
	/** The user's key in plain text, or null when they have none any more. */
	key(userId: string): string | null;
}

export interface ChatModelOptions {
	/** Default OPENROUTER_API_KEY. Without one, a chat turn fails with "not configured". */
	apiKey?: string;
	/**
	 * Another OpenRouter, such as the e2e tests' fake: default OPENROUTER_BASE_URL, the same
	 * setting Hotaru's own OpenRouter client reads. Unset: OpenRouter itself.
	 */
	baseUrl?: string;
	modelId?: string;
	/** Users who pay with their own key (SI-564): each gets a provider of their own. */
	ownKeys?: OwnChatKeys;
}

/** pi-ai's models, with OpenRouter set up from Hotaru's settings. */
export function chatModels(options: ChatModelOptions = {}): MutableModels {
	const apiKey = options.apiKey ?? process.env.OPENROUTER_API_KEY;
	const base = (options.baseUrl ?? process.env.OPENROUTER_BASE_URL)?.replace(/\/+$/, '');
	const modelId = options.modelId ?? chatModelId();
	// OpenRouter serves Anthropic's API under /api and OpenAI's under /api/v1.
	const api = (OPENROUTER_MODELS as Record<string, { api: string } | undefined>)[modelId]?.api;
	const baseUrl = base ? `${base}${api === 'anthropic-messages' ? '/api' : '/api/v1'}` : undefined;
	const provider = openrouterProvider();
	const models = createModels();
	const withKey = (key: string | null | undefined, source: string) =>
		key ? { auth: { apiKey: key, ...(baseUrl ? { baseUrl } : {}) }, source } : undefined;
	models.setProvider({
		...provider,
		auth: {
			apiKey: {
				name: 'OpenRouter API key',
				resolve: async () => withKey(apiKey, 'OPENROUTER_API_KEY')
			}
		}
	});
	for (const userId of options.ownKeys?.users() ?? []) {
		const id = ownKeyChatProvider(userId);
		// pi-ai routes a request by its model's provider, so the models carry this provider's ID.
		const own = <T extends { provider: string }>(list: readonly T[]) =>
			list.map((model) => ({ ...model, provider: id }));
		models.setProvider({
			...provider,
			id,
			name: 'OpenRouter (own key)',
			getModels: () => own(provider.getModels()),
			...(provider.getAllModels ? { getAllModels: () => own(provider.getAllModels!()) } : {}),
			auth: {
				apiKey: {
					name: 'OpenRouter API key',
					// Never the instance's key: without the user's own, the turn fails "not configured".
					resolve: async () => withKey(options.ownKeys?.key(userId), 'own key')
				}
			}
		} as typeof provider);
	}
	return models;
}
