/**
 * `hotaru send`: a message to the agent, and its answer (SI-559). The server takes the message
 * at once (202) and the agent answers later, so this follows the chat's events until the answer
 * is there, and asks for the whole chat every few seconds too, in case a proxy holds the events
 * back.
 */
import { randomUUID } from 'node:crypto';
import { HotaruApiError, type ChatMessage, type ChatResponse } from '@hotaru/sdk';
import { int } from './options.ts';
import { plural, safe } from './format.ts';
import { UsageError, type Command, type Context } from './types.ts';

const POLL_MS = 5_000;
const DEFAULT_TIMEOUT_S = 300;

export const send: Command = {
	name: 'send',
	args: '<message…>',
	summary: 'Sends a message to the agent and prints its answer (- reads it from stdin)',
	help: `  --item ID           Send an item along, for the agent to look at (up to 5)
  --no-wait           Don't wait for the answer
  --timeout SECONDS   Give up waiting after this long (default ${DEFAULT_TIMEOUT_S})`,
	options: {
		item: { type: 'string', multiple: true },
		'no-wait': { type: 'boolean' },
		timeout: { type: 'string' }
	},
	async run(ctx) {
		const text = await messageText(ctx);
		const itemIds = ctx.values.item as string[] | undefined;
		if (itemIds && itemIds.length > 5) throw new UsageError('Send at most 5 items along.');
		const timeoutS = int(ctx.values.timeout, 'timeout', 1, 86_400) ?? DEFAULT_TIMEOUT_S;
		const client = await ctx.client();
		const requestId = randomUUID();

		if (ctx.values['no-wait']) {
			const { submissionId } = await client.sendChat(text, requestId, itemIds);
			ctx.out({ submissionId }, 'Sent. The answer will be in the chat.');
			return;
		}

		const before = await client.chat();
		const after = Math.max(0, ...before.messages.map((m) => m.id));
		const stop = new AbortController();
		const onAbort = () => stop.abort();
		ctx.io.signal?.addEventListener('abort', onAbort, { once: true });
		let sawBusy = false;

		try {
			const answered = new Promise<ChatResponse>((resolve, reject) => {
				const consider = (chat: ChatResponse) => {
					if (chat.busy) sawBusy = true;
					if (answer(chat, text, after, before.failure, sawBusy)) resolve(chat);
				};
				void client.chatEvents({
					on: { chat: consider },
					onError: (error) => {
						const status = (error as { status?: number }).status;
						if (status === 401 || status === 403) {
							reject(new HotaruApiError(status, `The chat events answered HTTP ${status}`));
						}
					},
					signal: stop.signal
				});
				const poll = setInterval(() => {
					client.chat().then(consider, () => {});
				}, POLL_MS);
				const timeout = setTimeout(
					() =>
						reject(
							new Error(
								`No answer after ${timeoutS} s. The agent may still be at it: the answer will be in the chat.`
							)
						),
					timeoutS * 1000
				);
				stop.signal.addEventListener('abort', () => {
					clearInterval(poll);
					clearTimeout(timeout);
					reject(Object.assign(new Error('Stopped.'), { name: 'AbortError' }));
				});
			});
			// When sending fails, the finally below aborts and rejects this, with nobody waiting.
			answered.catch(() => {});
			// Sent after the baseline, so the answer can't come before we look for it.
			const { submissionId } = await client.sendChat(text, requestId, itemIds);
			ctx.note('Waiting for the agent…');
			const chat = await answered;
			const mine = ownMessage(chat, text, after)!;
			const messages = chat.messages.filter((m) => m.id > mine.id);
			const reply = messages
				.filter((m) => m.role === 'assistant')
				.map((m) => m.text)
				.join('\n\n');
			const failure = reply ? null : chat.failure;
			ctx.out({ submissionId, reply, messages, failure, actions: chat.actions }, () =>
				[
					reply || (failure ? '' : '(No answer in words.)'),
					chat.actions.length
						? `\nThe agent asks to (confirm in the app): \n${chat.actions.map((a) => `  - ${a.summary}`).join('\n')}`
						: ''
				]
					.filter(Boolean)
					.join('\n')
			);
			if (failure) {
				if (!ctx.json) ctx.io.stderr(`hotaru: The agent couldn't answer: ${safe(failure)}\n`);
				return 1;
			}
			if (chat.actions.length) ctx.note(`${plural(chat.actions.length, 'change')} wait for you.`);
		} finally {
			ctx.io.signal?.removeEventListener('abort', onAbort);
			stop.abort();
		}
	}
};

/** The message from the arguments, or all of stdin for `-` (or no words with something piped in). */
async function messageText(ctx: Context) {
	const words = ctx.positionals;
	const fromStdin =
		(words.length === 1 && words[0] === '-') || (!words.length && !ctx.io.stdinIsTTY);
	const text = fromStdin ? await ctx.io.readStdin() : words.join(' ');
	if (!text.trim())
		throw new UsageError('Send what? `hotaru send <message…>`, or pipe it in with `-`.');
	return text.trim();
}

/** Our message: the first user message after `after` with this text. */
function ownMessage(chat: ChatResponse, text: string, after: number): ChatMessage | undefined {
	return chat.messages.find((m) => m.id > after && m.role === 'user' && m.text.trim() === text);
}

/**
 * Whether the chat holds the answer to our message: the agent is done and either replied or
 * failed. A failure counts only once it's new, or after the agent was busy, so the last message's
 * failure isn't taken for this one's.
 */
export function answer(
	chat: ChatResponse,
	text: string,
	after: number,
	failureBefore: string | null,
	sawBusy: boolean
) {
	const mine = ownMessage(chat, text, after);
	if (!mine || chat.busy) return false;
	if (chat.messages.some((m) => m.id > mine.id && m.role !== 'user')) return true;
	return !!chat.failure && (sawBusy || chat.failure !== failureBefore);
}
