import { chatMessageRequest } from '@hotaru/sdk';
import { readBody } from '#lib/server/body.ts';
import { chat, chatCall, chatJson } from '#lib/server/chat.ts';
import type { RequestHandler } from './$types';

/**
 * Your agent chat (SI-547): the newest messages, whether the agent is answering, what it wrote so
 * far, and why the last message got no answer. docs/chat.md
 */
export const GET: RequestHandler = ({ locals }) =>
	chatCall(async () => chatJson(await chat().view(locals.user!.id)));

/**
 * Sends a message. The answer comes later: follow /api/v1/chat/events or ask GET again. The same
 * `requestId` sends it once. `itemIds` sends items of your stream along
 * (SI-550): they open the message as quotes the agent can look up. 402 over the monthly AI budget.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const { text, requestId, itemIds } = await readBody(request, chatMessageRequest);
	return chatCall(() => chat().send(locals.user!.id, text, requestId, itemIds), 202);
};
