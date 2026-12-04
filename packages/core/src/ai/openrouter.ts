// The one way Hotaru calls models and jev (SI-534). Every call checks the payers' monthly
// budget first and is recorded in the cost ledger with the cost OpenRouter reports, so the
// ledger can't miss a call a stage made. docs/costs.md
import type { Db } from '../db/client.ts';
import type { AiCallKind } from '../db/schema.ts';
import { recordAiCall, withinBudget } from './ledger.ts';
import {
	aiAccess,
	clearModelKeyError,
	NoModelKeyError,
	markModelKeyError,
	refusedKeyMessage,
	userModelKey
} from '../services/model-keys.ts';

export const OPENROUTER_URL = 'https://openrouter.ai';
/** Longest a call may take. Research calls with reasoning take up to a minute or so. */
const CALL_TIMEOUT_MS = 120_000;

/** A call was refused because every user it was for is over their monthly budget. */
export class BudgetExceededError extends Error {
	constructor() {
		super('Over the monthly AI budget.');
		this.name = 'BudgetExceededError';
	}
}

export class OpenRouterError extends Error {
	/** The HTTP status, or 0 when the response was an error in a 200 body. */
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = 'OpenRouterError';
		this.status = status;
	}
}

/** Who a call is for. They share its cost. */
export interface Payer {
	userIds: string[];
	/** The pipeline stage, or what else made the call (such as `chat`). */
	stage: string;
	itemId?: string | null;
	signal?: AbortSignal;
}

/**
 * A chat completion request, passed on to OpenRouter as it is: `model` or `models` (with
 * fallbacks), `messages`, `reasoning`, `response_format`, `max_tokens` and so on.
 */
export type ChatRequest = {
	model?: string;
	models?: string[];
	messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
} & Record<string, unknown>;

/** A jev decision request (docs/gate.md). */
export type DecisionRequest = {
	model: string;
	state: unknown;
	questions: Record<string, unknown>;
};

export type CallUsage = { tokensIn: number; tokensOut: number; costUsd: number };

/** Plain JSON, so a stage can keep it in a `once()` memo. */
export type ChatResult = {
	id: string;
	/** The model that answered: the first of `models` that worked. */
	model: string;
	content: string;
	usage: CallUsage;
};

export type DecisionResult = {
	id: string;
	model: string;
	/** jev's answers, by question. */
	answers: Record<string, unknown>;
	usage: CallUsage;
};

export interface AiClient {
	chat(request: ChatRequest, payer: Payer): Promise<ChatResult>;
	decide(request: DecisionRequest, payer: Payer): Promise<DecisionResult>;
}

export interface OpenRouterOptions {
	db: Db;
	/**
	 * The instance's key, for admins without a key of their own (SI-564, SI-578). Default
	 * OPENROUTER_API_KEY, read at the first call.
	 */
	apiKey?: string;
	/** Default OPENROUTER_BASE_URL, else https://openrouter.ai. Tests point it at a fake. */
	baseUrl?: string;
	fetch?: typeof fetch;
	now?: () => Date;
	log?: (message: string) => void;
}

type RawUsage = {
	prompt_tokens?: number;
	completion_tokens?: number;
	input_tokens?: number;
	output_tokens?: number;
	cost?: number;
};

export class OpenRouter implements AiClient {
	readonly #options: OpenRouterOptions;

	constructor(options: OpenRouterOptions) {
		this.#options = options;
	}

	async chat(request: ChatRequest, payer: Payer): Promise<ChatResult> {
		const json = await this.#call('/api/v1/chat/completions', request, payer, 'model', request);
		const choice = (json.choices as { message?: { content?: unknown } }[] | undefined)?.[0];
		const content = choice?.message?.content;
		return {
			id: json.id,
			model: json.model,
			content: typeof content === 'string' ? content : '',
			usage: json.usage
		};
	}

	async decide(request: DecisionRequest, payer: Payer): Promise<DecisionResult> {
		const json = await this.#call('/api/alpha/decisions', request, payer, 'jev', request);
		return {
			id: json.id,
			model: json.model,
			answers: (json.answers as Record<string, unknown> | undefined) ?? {},
			usage: json.usage
		};
	}

	async #call(
		path: string,
		body: unknown,
		payer: Payer,
		kind: AiCallKind,
		request: { model?: string; models?: string[] }
	): Promise<Record<string, unknown> & { id: string; model: string; usage: CallUsage }> {
		const { db } = this.#options;
		const now = this.#options.now ?? (() => new Date());
		// Only the users still within budget pay. If none is, nothing is called.
		const within = payer.userIds.filter((userId) => withinBudget(db, userId, now()));
		if (!within.length) throw new BudgetExceededError();
		// Only admins may use the instance's key (SI-578): a user without a key of their own neither
		// pays nor is a reason to call. If no payer is left, nothing is called.
		const access = new Map(within.map((userId) => [userId, aiAccess(db, userId)]));
		const allowed = within.filter((userId) => access.get(userId) !== 'none');
		if (!allowed.length) throw new NoModelKeyError();
		// A stopping stage starts no new call.
		payer.signal?.throwIfAborted();

		// A user with their own key (SI-564) pays with it, alone. The pipeline gives such users
		// units of their own (pipeline/task.ts), so a call's payers share one key; should they not,
		// the first payer's key decides, and only those who share it pay: on the instance's key,
		// only admins.
		const owner = allowed[0] as string;
		const ownKey = access.get(owner) === 'own';
		const userIds = ownKey
			? [owner]
			: allowed.filter((userId) => access.get(userId) === 'instance');
		const apiKey = ownKey
			? (userModelKey(db, owner) as string)
			: (this.#options.apiKey ?? process.env.OPENROUTER_API_KEY);
		if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set.');
		const response = await (this.#options.fetch ?? fetch)(
			`${this.#options.baseUrl ?? process.env.OPENROUTER_BASE_URL ?? OPENROUTER_URL}${path}`,
			{
				method: 'POST',
				headers: {
					authorization: `Bearer ${apiKey}`,
					'content-type': 'application/json',
					'http-referer': 'https://github.com/kogakure/hotaru',
					'x-title': 'Hotaru'
				},
				body: JSON.stringify(body),
				// Not the stage's signal: OpenRouter bills a call that was cut off, so a call that
				// started runs to its end and is recorded. The stage stops after it.
				signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
			}
		);
		let json: Record<string, unknown>;
		try {
			json = (await response.json()) as Record<string, unknown>;
		} catch {
			throw new OpenRouterError(
				response.ok ? 0 : response.status,
				`OpenRouter answered ${response.status} without a readable body.`
			);
		}
		const error = json.error as { message?: string } | undefined;
		// A refused own key (SI-576): revoked or not valid (401), or out of credit (402).
		if (ownKey && (response.status === 401 || response.status === 402))
			markModelKeyError(db, owner, refusedKeyMessage(response.status));
		if (!response.ok || error)
			throw new OpenRouterError(
				response.ok ? 0 : response.status,
				error?.message ?? `OpenRouter answered ${response.status}.`
			);

		if (ownKey) clearModelKeyError(db, owner);

		const raw = (json.usage ?? {}) as RawUsage;
		const usage: CallUsage = {
			tokensIn: raw.prompt_tokens ?? raw.input_tokens ?? 0,
			tokensOut: raw.completion_tokens ?? raw.output_tokens ?? 0,
			costUsd: typeof raw.cost === 'number' ? raw.cost : 0
		};
		if (typeof raw.cost !== 'number')
			(this.#options.log ?? console.warn)(
				`[ai] OpenRouter returned no cost for a ${payer.stage} call; recorded as $0.`
			);
		const id = typeof json.id === 'string' && json.id ? json.id : crypto.randomUUID();
		const model =
			typeof json.model === 'string'
				? json.model
				: (request.model ?? request.models?.[0] ?? 'unknown');
		// Recorded before returning, even if the stage was aborted meanwhile: it was paid for.
		recordAiCall(db, {
			callId: id,
			userIds,
			stage: payer.stage,
			itemId: payer.itemId,
			kind,
			model,
			...usage,
			at: now(),
			ownKey
		});
		return { ...json, id, model, usage };
	}
}

/** What OpenRouter says the API key has spent, for checking the ledger against it. */
export interface KeyUsage {
	usageUsd: number;
	dailyUsd: number;
	weeklyUsd: number;
	monthlyUsd: number;
	limitUsd: number | null;
	limitRemainingUsd: number | null;
}

/** GET /api/v1/key: the key's spend today, this week and this month (UTC). */
export async function openRouterKeyUsage(
	options: { apiKey?: string; baseUrl?: string; fetch?: typeof fetch } = {}
): Promise<KeyUsage> {
	const apiKey = options.apiKey ?? process.env.OPENROUTER_API_KEY;
	if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set.');
	const response = await (options.fetch ?? fetch)(
		`${options.baseUrl ?? OPENROUTER_URL}/api/v1/key`,
		{ headers: { authorization: `Bearer ${apiKey}` } }
	);
	if (!response.ok)
		throw new OpenRouterError(response.status, `OpenRouter answered ${response.status}.`);
	const { data } = (await response.json()) as { data: Record<string, number | null> };
	const num = (value: number | null | undefined) => (typeof value === 'number' ? value : 0);
	return {
		usageUsd: num(data.usage),
		dailyUsd: num(data.usage_daily),
		weeklyUsd: num(data.usage_weekly),
		monthlyUsd: num(data.usage_monthly),
		limitUsd: typeof data.limit === 'number' ? data.limit : null,
		limitRemainingUsd: typeof data.limit_remaining === 'number' ? data.limit_remaining : null
	};
}
