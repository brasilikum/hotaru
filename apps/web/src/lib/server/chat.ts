import {
	AgentActionError,
	ChatError,
	runtime,
	undoAgentAction,
	type AgentAction,
	type Chat,
	type ChatView
} from '@hotaru/core';
import { error, json } from '@sveltejs/kit';

/** The agent chat (SI-547). 503 while the pipeline, which opens durable.db, isn't running. */
export function chat(): Chat {
	const current = runtime().chat;
	if (!current) error(503, 'The chat isn’t running on this server.');
	return current;
}

/** A view as the API sends it: dates as ISO strings. */
export const chatJson = (view: ChatView) => ({
	...view,
	messages: view.messages.map((m) => ({ ...m, at: m.at.toISOString() })),
	actions: view.actions.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() }))
});

const STATUS = { budget: 402, invalid: 422, no_key: 403, unavailable: 503 } as const;

/** Runs a chat call and answers with its result, or with the ChatError as JSON. */
export async function chatCall(call: () => Promise<unknown>, status = 200): Promise<Response> {
	try {
		return json(await call(), { status });
	} catch (e) {
		if (!(e instanceof ChatError)) throw e;
		return json({ error: e.kind, message: e.message }, { status: STATUS[e.kind] });
	}
}

/**
 * Confirm or cancel a change the agent asked for (the chat tells the agent), or undo one it made
 * (SI-549). Throws AgentActionError when that's no longer possible.
 */
export async function decideAction(
	userId: string,
	id: string,
	action: 'confirm' | 'cancel' | 'undo'
): Promise<AgentAction> {
	if (action === 'undo') return undoAgentAction(runtime().db, userId, id);
	return chat().decide(userId, id, action);
}

/** An action as the API sends it. */
export const actionJson = (action: AgentAction) => ({
	...action,
	createdAt: action.createdAt.toISOString(),
	decidedAt: action.decidedAt?.toISOString() ?? null,
	undoneAt: action.undoneAt?.toISOString() ?? null
});

export const actionStatus = (e: unknown) =>
	e instanceof AgentActionError ? (e.kind === 'not_found' ? 404 : 409) : undefined;
