// Hotaru's real OpenRouter client in tests, against a fake fetch that notes the key of every call
// (SI-578). Unlike a fake AiClient, it goes through the client's guards: the budget, and who may
// use which key.
import { encryptSecret } from '../crypto/secrets.ts';
import type { Db } from '../db/client.ts';
import { userModelKeys } from '../db/schema.ts';
import { OpenRouter } from '../ai/openrouter.ts';

export const INSTANCE_KEY = 'sk-or-v1-instance-key-000000000000000000';

/** Stores a user's own key, as setModelKey() does once OpenRouter accepted it. */
export function storeModelKey(db: Db, userId: string, key: string) {
	db.insert(userModelKeys)
		.values({ userId, credentials: encryptSecret(key), hint: key.slice(-4) })
		.run();
}

/**
 * The client on INSTANCE_KEY. Each chat answers `content` (a function gets the call's number);
 * each jev decision `answers`. `keys` lists the key every call went out with, in order.
 */
export function recordingOpenRouter(
	db: Db,
	options: {
		content?: string | ((n: number) => string);
		answers?: Record<string, unknown>;
		now?: () => Date;
	} = {}
) {
	const keys: string[] = [];
	const fetch = (async (url: string, init: RequestInit) => {
		keys.push(String(new Headers(init.headers).get('authorization')).replace('Bearer ', ''));
		const n = keys.length;
		const content =
			typeof options.content === 'function' ? options.content(n) : (options.content ?? 'ok');
		return Response.json({
			id: `gen-${n}-${crypto.randomUUID()}`,
			model: 'openai/gpt-6-luna',
			choices: [{ message: { content } }],
			answers: options.answers ?? {},
			usage: String(url).endsWith('/decisions')
				? { input_tokens: 900, output_tokens: 0, cost: 0.0001 }
				: { prompt_tokens: 100, completion_tokens: 20, cost: 0.001 }
		});
	}) as typeof globalThis.fetch;
	const ai = new OpenRouter({ db, apiKey: INSTANCE_KEY, fetch, now: options.now });
	return { ai, keys };
}
