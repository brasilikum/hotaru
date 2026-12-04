/**
 * The background's side of the messages: every API call, through @hotaru/sdk. Kept apart from
 * the entrypoint so the tests can run it with a fake fetch.
 */
import { createClient, HotaruApiError } from '@hotaru/sdk';
import { MAX_LINKS } from './feed-links.ts';
import type { Answers, Feed, Request, Result } from './messages.ts';
import { instanceUrl, SettingsError, type Settings } from './settings.ts';

export interface ApiDeps {
	loadSettings: () => Promise<Settings>;
	fetch?: typeof globalThis.fetch;
}

type ApiRequest = Extract<Request, { type: 'test' | 'discover' | 'subscribe' | 'tags' }>;

/** Answers one API request. Never throws: a failure is `{ ok: false, message }`. */
export async function handleApi<R extends ApiRequest>(
	request: R,
	deps: ApiDeps
): Promise<Result<Answers[R['type']]>> {
	let instance = '';
	try {
		if (request.type === 'test') {
			instance = instanceUrl(request.url);
			const value = await client(instance, request.token.trim(), deps).me();
			return { ok: true, value } as Result<Answers[R['type']]>;
		}
		const settings = await deps.loadSettings();
		if (!settings.url || !settings.token) {
			return { ok: false, message: 'Set up your Hotaru first: its address and an API token.' };
		}
		instance = settings.url;
		const api = client(instance, settings.token, deps);
		const value = await answer(request, api, instance);
		return { ok: true, value } as Result<Answers[R['type']]>;
	} catch (error) {
		return failure(error, instance);
	}
}

type Client = ReturnType<typeof createClient>;

function client(instance: string, token: string, deps: ApiDeps): Client {
	if (!token) throw new SettingsError('Paste an API token.');
	return createClient({ baseUrl: instance, token, fetch: deps.fetch });
}

async function answer(request: ApiRequest, api: Client, instance: string) {
	switch (request.type) {
		case 'discover':
			return { feeds: await discover(api, request.url, request.links), instance };
		case 'subscribe': {
			const title = request.title.trim();
			const result = await api.subscribe({
				url: request.url,
				...(title ? { title } : {}),
				tags: request.tags
			});
			return { ...result, instance };
		}
		case 'tags':
			return (await api.tags()).map((tag) => tag.name);
		case 'test':
			throw new Error('unreachable');
	}
}

/**
 * The feeds at `url`, as the server finds them (YouTube channels, moved feeds, /feed and /rss).
 * When it finds none there, the page's own feed links are tried, for a page the server can't
 * see. Each feed once.
 */
export async function discover(
	api: Client,
	url: string,
	links: readonly string[]
): Promise<Feed[]> {
	try {
		return (await api.discover(url)).feeds;
	} catch (error) {
		const others = links.filter((link) => link !== url).slice(0, MAX_LINKS);
		if (!(error instanceof HotaruApiError && error.status === 422) || !others.length) throw error;
		const found = await Promise.allSettled(others.map((link) => api.discover(link)));
		const feeds = new Map<string, Feed>();
		for (const result of found) {
			if (result.status !== 'fulfilled') continue;
			for (const feed of result.value.feeds) if (!feeds.has(feed.url)) feeds.set(feed.url, feed);
		}
		if (!feeds.size) throw error;
		return [...feeds.values()];
	}
}

/** A failure in words for the popup. The server's own message wins when it sent one. */
export function failure(
	error: unknown,
	instance: string
): { ok: false; message: string; status?: number } {
	if (error instanceof SettingsError) return { ok: false, message: error.message };
	if (error instanceof HotaruApiError) {
		const status = error.status;
		if (status === 401) {
			return {
				ok: false,
				status,
				message:
					'Hotaru doesn’t know this token. Check it, or make a new one in Settings → API tokens.'
			};
		}
		if (error.detail) return { ok: false, status, message: error.detail };
		if (status === 404) {
			return {
				ok: false,
				status,
				message: `${instance} doesn’t look like a Hotaru. Check the address.`
			};
		}
		return {
			ok: false,
			status,
			message: `Hotaru answered with an error (HTTP ${status}). Try again.`
		};
	}
	if (error instanceof TypeError) {
		// fetch's own failure: offline, a wrong address, or no permission for the host.
		return {
			ok: false,
			message: `Can’t reach ${instance || 'your Hotaru'}. Check the address and that the extension may access it.`
		};
	}
	// The SDK checks every answer against its schema; zod's error says the two disagree.
	if (error instanceof Error && error.name === 'ZodError') {
		return {
			ok: false,
			message: 'Hotaru answered in a way this extension doesn’t understand. Update one of them.'
		};
	}
	return { ok: false, message: error instanceof Error ? error.message : String(error) };
}
