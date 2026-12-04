// A fake OpenRouter for the e2e tests, so no test calls the real one or pays (SI-539). It answers
// jev decisions like OpenRouter: an item whose title starts with "Filler" isn't worth the
// reader's attention, everything else is. Scores (0–3, SI-541): a title with "Hype" is pure hype
// and no signal, one with "Release" has top facts and signal, everything else is in between.
// Summaries (SI-536): "Summary of <title>." with two key points, from German when the text says
// "Deutsch". Keywords (SI-537): "Night sky", and "Fireflies" when the title has "Firefly".
// Same-story checks (SI-540): the same story when both titles say "Same story". The agent chat
// (SI-547): a streamed answer, "You said: <message>.", a word at a time. With tools (SI-549):
// "Increase the weight of <X>" calls update_keyword, "Delete the keyword <X>" calls
// delete_keyword, and the answer after a tool call is "Done: <the tool's result>". "… top Signal
// items about <X>" calls show_view with a card list, "… broken view" with an invalid table
// (SI-548). The user's own checks (SI-567), `check_*` questions: a yes/no is yes for a title with
// "Sponsored"; a scale's answer is its left end for a title with "Left", its right end for
// "Right", the middle otherwise; a choice picks its first option; a check doesn't apply to a
// title with "Lenses". Any other request is a 404, so the gate's fallback fails. Run by
// playwright.config.ts, and on FAKE_OPENROUTER_PORT by `pnpm dev:faux` (scripts/dev-faux.ts,
// SI-561), so the app runs on this machine without a key or costs. Users' own keys (SI-564):
// GET /api/v1/key accepts the instance's key and any key that starts with "sk-or-e2e-", and
// GET /e2e/chat-keys lists which key each streamed chat message came with. A refused own key
// (SI-576): a key with "-revoked-" passes that check but its chat and model calls answer 401, one
// with "-broke-" 402 (out of credit), as OpenRouter does.
import { createServer, type ServerResponse } from 'node:http';
import { E2E_OPENROUTER_PORT } from '../playwright.config.ts';

const usage = { input_tokens: 1200, output_tokens: 0, cost: 0.00005 };

/** Which key each streamed chat message came with: what the user said, and the key. */
const chatKeys: { said: string; key: string }[] = [];
const bearer = (header: string | undefined) => header?.replace(/^Bearer /, '') ?? '';

type ChatRequest = {
	messages?: { role?: string; content: string | { type: string; text?: string }[] | null }[];
	tools?: { function?: { name?: string } }[];
};

const contentText = (content: string | { type: string; text?: string }[] | null | undefined) =>
	typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('');

type Question = { type?: string; criteria?: unknown };

/** Answers to the user's own checks (SI-567), from the item's title. */
function checkAnswers(questions: Record<string, Question>, title: string) {
	const answers: Record<string, unknown> = {};
	for (const [key, question] of Object.entries(questions)) {
		if (!key.startsWith('check_')) continue;
		if (key.endsWith('_applies'))
			answers[key] = { type: 'noul', noul: title.includes('Lenses') ? 0.1 : 0.9 };
		else if (question.type === 'noul')
			answers[key] = { type: 'noul', noul: title.includes('Sponsored') ? 0.92 : 0.08 };
		else if (question.type === 'score') {
			const top = (question.criteria as unknown[]).length - 1;
			const level = title.includes('Left') ? 0 : title.includes('Right') ? top : top / 2;
			answers[key] = { type: 'score', score: level };
		} else if (question.type === 'choice') {
			const options = Object.keys(question.criteria as object);
			answers[key] = {
				type: 'choice',
				choice: options[0],
				probabilities: Object.fromEntries(
					options.map((o, i) => [o, i === 0 ? 0.8 : 0.2 / (options.length - 1)])
				)
			};
		}
	}
	return answers;
}

/** The tool call a message asks for, when the request offers that tool. */
function toolCallFor(request: ChatRequest, said: string) {
	const offered = new Set(request.tools?.map((tool) => tool.function?.name));
	const increase = /increase the weight of ([\p{L}\d]+)/iu.exec(said);
	if (increase && offered.has('update_keyword'))
		return {
			name: 'update_keyword',
			arguments: { name: increase[1], change: 25, create_if_missing: true }
		};
	const remove = /delete the keyword ([\p{L}\d]+)/iu.exec(said);
	if (remove && offered.has('delete_keyword'))
		return { name: 'delete_keyword', arguments: { name: remove[1] } };
	// Generative UI (SI-548): a card list, and a table whose row is one cell short.
	const top = /top signal items about ([\p{L}\d]+)/iu.exec(said);
	if (top && offered.has('show_view'))
		return {
			name: 'show_view',
			arguments: {
				title: `This week’s top Signal items about ${top[1]}`,
				blocks: [{ type: 'card_list', about: top[1], since_days: 7, sort: 'signal' }]
			}
		};
	if (/broken view/i.test(said) && offered.has('show_view'))
		return {
			name: 'show_view',
			arguments: {
				title: 'Broken',
				blocks: [{ type: 'table', columns: ['A', 'B'], rows: [['only one']] }]
			}
		};
	return undefined;
}

/**
 * The chat's answer as OpenAI-style server-sent chunks, a word every 60 ms, then the usage: a tool
 * call when the message asks for one, the tool's result after a call, an echo otherwise.
 */
function streamChat(res: ServerResponse, request: ChatRequest) {
	const lastMessage = request.messages?.at(-1);
	const said = contentText(request.messages?.findLast((m) => m.role === 'user')?.content);
	const id = `gen-${crypto.randomUUID()}`;
	const chunk = (body: object) =>
		res.write(
			`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model: 'deepseek/e2e', ...body })}\n\n`
		);
	const finish = (reason: string, tokens: number) => {
		chunk({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
		chunk({
			choices: [],
			usage: {
				prompt_tokens: 300,
				completion_tokens: tokens,
				total_tokens: 300 + tokens,
				cost: 0.0001
			}
		});
		res.end('data: [DONE]\n\n');
	};
	res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });

	const call = lastMessage?.role === 'user' ? toolCallFor(request, said) : undefined;
	if (call) {
		const callId = `call_${crypto.randomUUID().slice(0, 8)}`;
		chunk({
			choices: [
				{
					index: 0,
					delta: {
						role: 'assistant',
						content: null,
						tool_calls: [
							{
								index: 0,
								id: callId,
								type: 'function',
								function: { name: call.name, arguments: '' }
							}
						]
					}
				}
			]
		});
		chunk({
			choices: [
				{
					index: 0,
					delta: {
						tool_calls: [{ index: 0, function: { arguments: JSON.stringify(call.arguments) } }]
					}
				}
			]
		});
		return setTimeout(() => finish('tool_calls', 20), 60);
	}

	const answer =
		lastMessage?.role === 'tool'
			? `Done: ${contentText(lastMessage.content).trim()}`
			: `You said: ${said.trim()}.`;
	const words = answer.split(/(?<= )/u);
	chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] });
	let n = 0;
	const next = () => {
		if (n < words.length) {
			chunk({ choices: [{ index: 0, delta: { content: words[n++] } }] });
			setTimeout(next, 60);
			return;
		}
		finish('stop', words.length);
	};
	setTimeout(next, 60);
}

createServer((req, res) => {
	let body = '';
	req.on('data', (chunk: Buffer) => (body += chunk.toString()));
	req.on('end', () => {
		const send = (status: number, json: unknown) => {
			res.writeHead(status, { 'content-type': 'application/json' });
			res.end(JSON.stringify(json));
		};
		if (req.method === 'GET' && req.url === '/api/v1/key') {
			const key = bearer(req.headers.authorization);
			return key === 'e2e-only-key' || key.startsWith('sk-or-e2e-')
				? send(200, { data: { usage: 0, limit: null } })
				: send(401, { error: { message: 'No auth credentials found' } });
		}
		if (req.method === 'GET' && req.url === '/e2e/chat-keys') return send(200, chatKeys);
		if (req.method === 'GET') return send(200, { ok: true });
		const key = bearer(req.headers.authorization);
		if (key.includes('-revoked-'))
			return send(401, { error: { message: 'User not found.', code: 401 } });
		if (key.includes('-broke-'))
			return send(402, {
				error: {
					message: 'Insufficient credits. Add more using https://openrouter.ai/settings/credits',
					code: 402
				}
			});
		const request = JSON.parse(body || '{}') as {
			state?: { title?: string };
			questions?: Record<string, Question>;
			response_format?: { json_schema?: { name?: string } };
			messages?: { role?: string; content: string | { type: string; text?: string }[] }[];
			tools?: { function?: { name?: string } }[];
			stream?: boolean;
		};
		if (req.url === '/api/v1/chat/completions' && request.stream) {
			const said = contentText(request.messages?.findLast((m) => m.role === 'user')?.content);
			chatKeys.push({ said, key: bearer(req.headers.authorization) });
			return streamChat(res, request);
		}
		if (
			req.url === '/api/v1/chat/completions' &&
			request.response_format?.json_schema?.name === 'item_summary'
		) {
			const text = String(request.messages?.at(-1)?.content ?? '');
			const itemTitle = /^Title: (.*)$/m.exec(text)?.[1] ?? '';
			return send(200, {
				id: `gen-${crypto.randomUUID()}`,
				model: 'openai/gpt-6-luna-e2e',
				choices: [
					{
						message: {
							content: JSON.stringify({
								summary: `Summary of ${itemTitle}.`,
								key_points: ['The first key point.', 'The second key point.'],
								language: text.includes('Deutsch') ? 'de' : 'en'
							})
						}
					}
				],
				usage: { prompt_tokens: 2400, completion_tokens: 80, cost: 0.0002 }
			});
		}
		// Claim checks (SI-551): the first claim is supported by source 1 when there is one, the
		// second disputed by it, the third unverified.
		if (
			req.url === '/api/v1/chat/completions' &&
			request.response_format?.json_schema?.name === 'item_research'
		) {
			const text = String(request.messages?.at(-1)?.content ?? '');
			const cited = text.includes('\n[1] ') ? [1] : [];
			return send(200, {
				id: `gen-${crypto.randomUUID()}`,
				model: 'deepseek/deepseek-v4.1-flash-e2e',
				choices: [
					{
						message: {
							content: JSON.stringify({
								summary: 'Mostly holds up.',
								claims: [
									{
										claim: 'The launch happened.',
										verdict: 'supported',
										note: 'Source 1 agrees.',
										source_numbers: cited
									},
									{
										claim: 'It cost a billion.',
										verdict: 'disputed',
										note: 'Source 1 says less.',
										source_numbers: cited
									},
									{
										claim: 'Crowds cheered.',
										verdict: 'unverified',
										note: 'No one else says.',
										source_numbers: []
									}
								]
							})
						}
					}
				],
				usage: { prompt_tokens: 3000, completion_tokens: 400, cost: 0.004 }
			});
		}
		if (
			req.url === '/api/v1/chat/completions' &&
			request.response_format?.json_schema?.name === 'item_keywords'
		) {
			const text = String(request.messages?.at(-1)?.content ?? '');
			const itemTitle = /^Title: (.*)$/m.exec(text)?.[1] ?? '';
			const keywords = ['Night sky', ...(itemTitle.includes('Firefly') ? ['Fireflies'] : [])];
			return send(200, {
				id: `gen-${crypto.randomUUID()}`,
				model: 'openai/gpt-6-luna-e2e',
				choices: [{ message: { content: JSON.stringify({ keywords }) } }],
				usage: { prompt_tokens: 900, completion_tokens: 12, cost: 0.00004 }
			});
		}
		// Topics over the keywords (SI-552): art words go in "Art", buildings in "Architecture", the
		// rest in "Other".
		if (
			req.url === '/api/v1/chat/completions' &&
			request.response_format?.json_schema?.name === 'keyword_topics'
		) {
			const names = String(request.messages?.at(-1)?.content ?? '')
				.split('\n')
				.slice(1)
				.filter(Boolean);
			const topicOf = (name: string) =>
				/paint|photo|museum/i.test(name)
					? 'Art'
					: /bauhaus|building|archit/i.test(name)
						? 'Architecture'
						: 'Other';
			const topics = ['Art', 'Architecture', 'Other']
				.map((name) => ({ name, keywords: names.filter((k) => topicOf(k) === name) }))
				.filter((t) => t.keywords.length);
			return send(200, {
				id: `gen-${crypto.randomUUID()}`,
				model: 'openai/gpt-6-luna-e2e',
				choices: [{ message: { content: JSON.stringify({ topics }) } }],
				usage: { prompt_tokens: 600, completion_tokens: 120, cost: 0.0004 }
			});
		}
		// A web page's recipe (SI-556): its <article>s when it has some, else watch the page.
		if (
			req.url === '/api/v1/chat/completions' &&
			request.response_format?.json_schema?.name === 'web_recipe'
		) {
			const outline = String(request.messages?.at(-1)?.content ?? '');
			const list = outline.includes('<article');
			const recipe = {
				mode: list ? 'list' : 'page',
				item: list ? 'article' : '',
				title: '',
				url: '',
				date: '',
				summary: '',
				image: '',
				author: '',
				content: '',
				reason: list ? 'The page lists its posts as articles.' : 'The page lists no posts.'
			};
			return send(200, {
				id: `gen-${crypto.randomUUID()}`,
				model: 'openai/gpt-6-luna-e2e',
				choices: [{ message: { content: JSON.stringify(recipe) } }],
				usage: { prompt_tokens: 12000, completion_tokens: 80, cost: 0.0025 }
			});
		}
		// Same-story checks (SI-540): the same story when both titles say "Same story".
		const pair = request.state as
			{ candidate?: { title?: string }; existing?: { title?: string } } | undefined;
		if (req.url === '/api/alpha/decisions' && pair?.candidate) {
			const same =
				Boolean(pair.candidate.title?.includes('Same story')) &&
				Boolean(pair.existing?.title?.includes('Same story'));
			return send(200, {
				id: `gen-${crypto.randomUUID()}`,
				model: 'typesafe/jev-e2e',
				answers: {
					same: { type: 'noul', noul: same ? 0.93 : 0.08 },
					sufficient: { type: 'noul', noul: 0.95 }
				},
				usage
			});
		}
		const title = request.state?.title ?? '';
		const filler = title.startsWith('Filler');
		const hype = title.includes('Hype');
		const release = title.includes('Release');
		const score = (level: number) => ({ type: 'score', score: level });
		if (req.url === '/api/alpha/decisions')
			return send(200, {
				id: `gen-${crypto.randomUUID()}`,
				model: 'typesafe/jev-e2e',
				answers: {
					...(request.questions?.worth
						? {
								worth: { type: 'noul', noul: filler ? 0.12 : 0.88 },
								hype: score(hype ? 3 : 0.3),
								facts: score(release ? 3 : 1.5),
								signal: score(hype ? 0 : release ? 3 : 2)
							}
						: {}),
					...checkAnswers(request.questions ?? {}, title)
				},
				usage
			});
		send(404, { error: { message: `No fake for ${req.method} ${req.url}` } });
	});
}).listen(Number(process.env.FAKE_OPENROUTER_PORT) || E2E_OPENROUTER_PORT, '127.0.0.1');
