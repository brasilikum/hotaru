import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApiDocument, type ChatResponse } from '@hotaru/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from './cli.ts';
import { commands } from './commands.ts';
import { resolveServer } from './config.ts';
import { answer } from './send.ts';
import { item, itemDetail, me } from './fixtures.ts';
import type { Io } from './types.ts';

const TOKEN = 'hotaru_secret_token_value';

const emptyChat: ChatResponse = {
	messages: [],
	busy: false,
	pending: null,
	failure: null,
	actions: []
};

interface Call {
	method: string;
	path: string;
	body?: unknown;
	auth?: string;
}

/** An event stream that stays open until the request aborts. `push` sends an event. */
function eventStream(signal?: AbortSignal | null) {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(c) {
			controller = c;
			c.enqueue(encoder.encode('retry: 10\n: connected\n\n'));
		}
	});
	signal?.addEventListener('abort', () => {
		try {
			controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
		} catch {
			// Already closed.
		}
	});
	return {
		response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
		push: (event: string, data: unknown) => {
			try {
				controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
			} catch {
				// The client hung up already.
			}
		}
	};
}

/** A fake Hotaru server: every endpoint the commands use, answering as the real one would. */
function fakeServer(
	overrides: {
		chat?: () => ChatResponse;
		onChatEvents?: (push: (data: ChatResponse) => void) => void;
	} = {}
) {
	const calls: Call[] = [];
	let chatPush: ((data: ChatResponse) => void) | undefined;
	const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
	const fetch = (async (input: string | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const method = init?.method ?? 'GET';
		const headers = (init?.headers ?? {}) as Record<string, string>;
		const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
		calls.push({ method, path: `${url.pathname}${url.search}`, body, auth: headers.authorization });
		const route = `${method} ${url.pathname}`;
		switch (route) {
			case 'GET /health':
				return json({ status: 'ok', startedAt: '2026-11-18T08:00:00.000Z' });
			case 'GET /api/v1/me':
				return json(me);
			case 'GET /api/v1/stream':
				return json({ items: [item], nextCursor: 'c2', unreadCount: 7 });
			case 'GET /api/v1/stream/new':
				return json({ count: 0 });
			case 'GET /api/v1/search':
				return json({
					results: [
						{
							...item,
							titleParts: [{ text: 'Fireflies at dusk', match: true }],
							snippet: [
								{ text: 'They ', match: false },
								{ text: 'glow', match: true }
							]
						}
					],
					nextOffset: null
				});
			case 'PATCH /api/v1/items/i1':
			case 'PATCH /api/v1/items/i2':
				return json({ updated: 1 });
			case 'GET /api/v1/items/i1':
				return json(itemDetail);
			case 'GET /api/v1/chat':
				return json(overrides.chat?.() ?? emptyChat);
			case 'POST /api/v1/chat':
				return json({ submissionId: 41 }, 202);
			case 'GET /api/v1/openapi.json':
				return json(openApiDocument());
			case 'GET /api/v1/events': {
				const stream = eventStream(init?.signal);
				setTimeout(() => stream.push('items', { count: 2 }), 5);
				return stream.response;
			}
			case 'GET /api/v1/chat/events': {
				const stream = eventStream(init?.signal);
				chatPush = (data) => stream.push('chat', data);
				overrides.onChatEvents?.(chatPush);
				return stream.response;
			}
			default:
				return json({ message: `No route ${route}` }, 404);
		}
	}) as typeof globalThis.fetch;
	return { fetch, calls, pushChat: (data: ChatResponse) => chatPush?.(data) };
}

let dir: string;
let configFile: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'hotaru-cli-'));
	configFile = join(dir, 'config.json');
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** Runs the CLI in-process and collects what it prints. */
async function cli(
	argv: string[],
	options: {
		fetch?: typeof globalThis.fetch;
		env?: NodeJS.ProcessEnv;
		stdin?: string;
		/** Abort (like Ctrl-C) once stdout got something: for `watch`. */
		stopOnOutput?: boolean;
	} = {}
) {
	const stop = new AbortController();
	let stdout = '';
	let stderr = '';
	const io: Io = {
		env: { HOTARU_CONFIG: configFile, ...options.env },
		stdout: (text) => {
			stdout += text;
			if (options.stopOnOutput) stop.abort();
		},
		stderr: (text) => {
			stderr += text;
		},
		readStdin: async () => options.stdin ?? '',
		stdinLines: async function* () {
			yield* (options.stdin ?? '').split('\n');
		},
		stdinIsTTY: options.stdin === undefined,
		fetch: options.fetch,
		signal: stop.signal
	};
	const code = await run(argv, io);
	return { code, stdout, stderr };
}

const withServer = { HOTARU_URL: 'http://hotaru.test', HOTARU_TOKEN: TOKEN };

/** Every line of stdout is JSON. */
const jsonLines = (stdout: string) =>
	stdout
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line) as Record<string, unknown>);

describe('--json on every command (SI-559)', () => {
	// One successful call per command. A new command without a case fails the first test.
	// `refuses`: a command for people only (the TUI), which answers --json with a usage error.
	const cases: Record<
		string,
		{ argv: string[]; stopOnOutput?: boolean; stdin?: string; refuses?: true }
	> = {
		status: { argv: ['status'] },
		feed: { argv: ['feed', '--unread'] },
		search: { argv: ['search', 'fireflies'] },
		star: { argv: ['star', 'i1'] },
		label: { argv: ['label', 'i1', 'signal', 'facts'] },
		send: { argv: ['send', '--no-wait', 'Hello'] },
		watch: { argv: ['watch'], stopOnOutput: true },
		mcp: {
			argv: ['mcp'],
			stdin: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
		},
		doctor: { argv: ['doctor'] },
		server: { argv: ['server', 'list'] },
		tui: { argv: ['tui'], refuses: true }
	};

	it('has a case for each command', () => {
		expect(Object.keys(cases).sort()).toEqual(commands.map((c) => c.name).sort());
	});

	it.each(commands.map((c) => c.name))('%s prints only JSON when it works', async (name) => {
		const { argv, stopOnOutput, stdin, refuses } = cases[name]!;
		const { fetch } = fakeServer();
		const { code, stdout, stderr } = await cli([...argv, '--json'], {
			fetch,
			env: withServer,
			stopOnOutput,
			stdin
		});
		if (refuses) {
			expect({ code, stderr }).toEqual({ code: 2, stderr: '' });
			expect(jsonLines(stdout)[0]).toMatchObject({ error: { code: 'usage' } });
			return;
		}
		expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
		expect(jsonLines(stdout).length).toBeGreaterThan(0);
		expect(stdout).not.toContain(TOKEN);
	});

	it.each(commands.map((c) => c.name))('%s prints a JSON error when it fails', async (name) => {
		// No server anywhere, and for `server` a name it doesn't know.
		const argv = name === 'server' ? ['server', 'use', 'nowhere'] : cases[name]!.argv;
		const { code, stdout, stderr } = await cli([...argv, '--json']);
		expect(code).not.toBe(0);
		expect(stderr).toBe('');
		const [result] = jsonLines(stdout);
		// doctor reports its failed checks; the others an error.
		expect(result).toSatisfy((r: Record<string, unknown>) => 'error' in r || r.ok === false);
	});

	it('gives the API error with its status', async () => {
		const fetch = (async () =>
			new Response(
				JSON.stringify({ message: 'This token can’t start work. Create a cron or write token.' }),
				{
					status: 403
				}
			)) as typeof globalThis.fetch;
		const { code, stdout } = await cli(['star', 'i1', '--json'], { fetch, env: withServer });
		expect(code).toBe(1);
		expect(JSON.parse(stdout)).toEqual({
			error: {
				code: 'api',
				status: 403,
				message: 'This token can’t start work. Create a cron or write token.'
			}
		});
	});

	it('says when the server is out of reach', async () => {
		const fetch = (async () => {
			throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
		}) as typeof globalThis.fetch;
		const { code, stdout } = await cli(['feed', '--json'], { fetch, env: withServer });
		expect(code).toBe(1);
		expect(JSON.parse(stdout).error).toEqual({
			code: 'network',
			message: "Couldn't reach http://hotaru.test (ECONNREFUSED)."
		});
	});

	it('calls a usage mistake exit code 2', async () => {
		for (const argv of [
			['feed', '--limit', '500'],
			['feed', '--nope'],
			['label', 'i1', 'spicy'],
			['nope']
		]) {
			const { code, stdout } = await cli([...argv, '--json'], { env: withServer });
			expect(code).toBe(2);
			expect(JSON.parse(stdout).error.code).toBe('usage');
		}
	});
});

describe('commands', () => {
	it('feed passes its filters and prints one line per item', async () => {
		const { fetch, calls } = fakeServer();
		const { code, stdout, stderr } = await cli(
			['feed', '-u', '--sort', 'signal', '-n', '5', '--min-signal', '0.6'],
			{ fetch, env: withServer }
		);
		expect(code).toBe(0);
		expect(calls[0]).toMatchObject({
			path: '/api/v1/stream?unread=true&sort=signal&minSignal=0.6&limit=5',
			auth: `Bearer ${TOKEN}`
		});
		expect(stdout).toMatch(/^i1 {2}\S+ \S+ {2}● {3}Night Notes · Fireflies at dusk\n$/);
		expect(stderr).toBe('7 unread · next page: --cursor c2\n');
	});

	it('feed strips terminal control characters from server text, not from --json', async () => {
		const { fetch: base } = fakeServer();
		const evil = '\u001b]0;pwned\u0007\u001b[2JFireflies\u009b at dusk';
		const fetch = (async (input: string | URL, init?: RequestInit) => {
			const response = await base(input, init);
			if (!String(input).includes('/api/v1/stream')) return response;
			const body = (await response.text()).replace(
				'Fireflies at dusk',
				JSON.stringify(evil).slice(1, -1)
			);
			return new Response(body, { status: response.status });
		}) as typeof globalThis.fetch;
		const text = await cli(['feed'], { fetch, env: withServer });
		expect(text.stdout).toContain('Night Notes · ]0;pwned[2JFireflies at dusk\n');
		for (const c of ['\u001b', '\u0007', '\u009b']) expect(text.stdout).not.toContain(c);
		const json = await cli(['feed', '--json'], { fetch, env: withServer });
		const [page] = jsonLines(json.stdout) as [{ items: { title: string }[] }];
		expect(page.items[0]?.title).toBe(evil);
	});

	it('search marks the hits', async () => {
		const { fetch, calls } = fakeServer();
		const { stdout } = await cli(['search', 'glow', 'worm', '--unread', '--newest'], {
			fetch,
			env: withServer
		});
		expect(calls[0]?.path).toBe('/api/v1/search?q=glow+worm&read=false&sort=newest');
		expect(stdout).toContain('    They «glow»');
	});

	it('star stars each item, and --remove takes the stars back', async () => {
		const { fetch, calls } = fakeServer();
		expect((await cli(['star', 'i1', 'i2'], { fetch, env: withServer })).stdout).toBe(
			'Starred 2 items.\n'
		);
		await cli(['star', '-r', 'i1'], { fetch, env: withServer });
		expect(calls.map((c) => [c.path, c.body])).toEqual([
			['/api/v1/items/i1', { starred: true }],
			['/api/v1/items/i2', { starred: true }],
			['/api/v1/items/i1', { starred: false }]
		]);
	});

	it('label shows the labels, sets exactly the named ones, and clears them', async () => {
		const { fetch, calls } = fakeServer();
		expect((await cli(['label', 'i1'], { fetch, env: withServer })).stdout).toBe(
			'Labels: signal\n'
		);
		expect((await cli(['label', 'i1', 'Hype,signal'], { fetch, env: withServer })).stdout).toBe(
			'Labels: signal, hype\n'
		);
		await cli(['label', 'i1', '--clear'], { fetch, env: withServer });
		expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
			{ labels: ['signal', 'hype'] },
			{ labels: [] }
		]);
	});

	it('status never shows the token', async () => {
		const { fetch } = fakeServer();
		const { code, stdout } = await cli(['status'], { fetch, env: withServer });
		expect(code).toBe(0);
		expect(stdout).toContain('Ada (@ada)');
		expect(stdout).toContain('write scope');
		expect(stdout).toMatch(/Unread +7/);
		expect(stdout).not.toContain(TOKEN);
	});

	it('watch prints each arrival as a JSON line', async () => {
		const { fetch } = fakeServer();
		const { code, stdout } = await cli(['watch', '--json'], {
			fetch,
			env: withServer,
			stopOnOutput: true
		});
		expect(code).toBe(0);
		expect(jsonLines(stdout)).toEqual([
			{ event: 'items', count: 2, total: 2, at: expect.any(String) }
		]);
	});

	it('watch stops with an error when the token is refused', async () => {
		const fetch = (async () => new Response('', { status: 401 })) as typeof globalThis.fetch;
		const { code, stdout } = await cli(['watch', '--json'], { fetch, env: withServer });
		expect(code).toBe(1);
		expect(JSON.parse(stdout).error).toMatchObject({ code: 'api', status: 401 });
	});
});

describe('send', () => {
	const user = (id: number, text: string) => ({
		id,
		role: 'user' as const,
		text,
		at: '2026-11-19T10:00:00.000Z'
	});
	const assistant = (id: number, text: string) => ({
		id,
		role: 'assistant' as const,
		text,
		at: '2026-11-19T10:00:01.000Z'
	});

	it('sends, waits for the answer and prints it', async () => {
		const before: ChatResponse = {
			...emptyChat,
			messages: [user(1, 'Earlier'), assistant(2, 'Old answer')]
		};
		let pushed = false;
		const { fetch, calls } = fakeServer({
			chat: () => before,
			onChatEvents: (push) => {
				push(before);
				// The answer arrives a moment after the message was sent.
				const wait = setInterval(() => {
					if (!calls.some((c) => c.method === 'POST') || pushed) return;
					pushed = true;
					clearInterval(wait);
					push({ ...before, busy: true, messages: [...before.messages, user(3, 'What is new?')] });
					push({
						...before,
						messages: [
							...before.messages,
							user(3, 'What is new?'),
							assistant(4, 'Three fireflies.')
						]
					});
				}, 2);
			}
		});
		const { code, stdout, stderr } = await cli(['send', 'What', 'is', 'new?'], {
			fetch,
			env: withServer
		});
		expect({ code, stdout, stderr }).toEqual({
			code: 0,
			stdout: 'Three fireflies.\n',
			stderr: 'Waiting for the agent…\n'
		});
		const post = calls.find((c) => c.method === 'POST')!;
		expect(post.body).toMatchObject({ text: 'What is new?', requestId: expect.any(String) });
	});

	it('fails cleanly, as JSON, when the server refuses the message', async () => {
		const { fetch: base } = fakeServer();
		const fetch = (async (input: string | URL, init?: RequestInit) =>
			init?.method === 'POST'
				? new Response(JSON.stringify({ message: 'You’re over your monthly AI budget.' }), {
						status: 402
					})
				: base(input, init)) as typeof globalThis.fetch;
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);
		try {
			const { code, stdout, stderr } = await cli(['send', 'Hi', '--json'], {
				fetch,
				env: withServer
			});
			// Give a stray rejection the chance to surface.
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect({ code, stderr }).toEqual({ code: 1, stderr: '' });
			expect(JSON.parse(stdout).error).toEqual({
				code: 'api',
				status: 402,
				message: 'You’re over your monthly AI budget.'
			});
			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
	});

	it('reads the message from stdin with -', async () => {
		const { fetch, calls } = fakeServer();
		await cli(['send', '--no-wait', '-', '--json'], {
			fetch,
			env: withServer,
			stdin: 'From a pipe\n'
		});
		expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ text: 'From a pipe' });
	});

	it('knows when the answer is there', () => {
		const mine = user(5, 'Hi');
		const chat = (patch: Partial<ChatResponse>): ChatResponse => ({ ...emptyChat, ...patch });
		// Not sent yet, or still answering.
		expect(answer(chat({ messages: [user(2, 'Hi')] }), 'Hi', 4, null, false)).toBe(false);
		expect(answer(chat({ messages: [mine], busy: true }), 'Hi', 4, null, true)).toBe(false);
		// Answered.
		expect(answer(chat({ messages: [mine, assistant(6, 'Hello')] }), 'Hi', 4, null, true)).toBe(
			true
		);
		// The last message's failure isn't this one's, until the agent worked on it.
		expect(answer(chat({ messages: [mine], failure: 'old' }), 'Hi', 4, 'old', false)).toBe(false);
		expect(answer(chat({ messages: [mine], failure: 'old' }), 'Hi', 4, 'old', true)).toBe(true);
		expect(answer(chat({ messages: [mine], failure: 'new' }), 'Hi', 4, 'old', false)).toBe(true);
	});
});

describe('servers', () => {
	it('adds, lists, picks and removes servers, the tokens readable only by you', async () => {
		const add = await cli(['server', 'add', 'local', 'http://localhost:5173/', '--token-stdin'], {
			stdin: `${TOKEN}\n`
		});
		expect(add).toMatchObject({ code: 0, stdout: 'Added local (default).\n' });
		await cli(['server', 'add', 'vps', 'https://hotaru.example.test', '--token', 'hotaru_vps']);
		expect((await stat(configFile)).mode & 0o777).toBe(0o600);
		expect(JSON.parse(await readFile(configFile, 'utf8'))).toEqual({
			default: 'local',
			servers: {
				local: { url: 'http://localhost:5173', token: TOKEN },
				vps: { url: 'https://hotaru.example.test', token: 'hotaru_vps' }
			}
		});

		const list = await cli(['server', 'list', '--json']);
		expect(list.stdout).not.toContain(TOKEN);
		expect(JSON.parse(list.stdout)).toMatchObject({
			default: 'local',
			servers: [
				{ name: 'local', url: 'http://localhost:5173', token: true, default: true },
				{ name: 'vps', url: 'https://hotaru.example.test', token: true, default: false }
			]
		});

		await cli(['server', 'use', 'vps']);
		const { fetch, calls } = fakeServer();
		await cli(['feed'], { fetch });
		await cli(['feed', '--server', 'local'], { fetch });
		expect(calls.map((c) => c.auth)).toEqual(['Bearer hotaru_vps', `Bearer ${TOKEN}`]);

		await cli(['server', 'remove', 'vps']);
		expect(JSON.parse(await readFile(configFile, 'utf8')).default).toBe('local');
	});

	it('refuses a token that is not a Hotaru token, and a broken config', async () => {
		expect((await cli(['server', 'add', 'x', 'http://x.test', '--token', 'ghp_nope'])).code).toBe(
			2
		);
		await writeFile(configFile, '{ nope');
		const { code, stderr } = await cli(['feed']);
		expect(code).toBe(1);
		expect(stderr).toContain("isn't valid JSON");
	});

	it('takes HOTARU_URL over the config, and HOTARU_TOKEN over a configured token', () => {
		const config = { default: 'a', servers: { a: { url: 'http://a.test', token: 'hotaru_a' } } };
		expect(
			resolveServer(config, { HOTARU_URL: 'http://e.test', HOTARU_TOKEN: 'hotaru_e' })
		).toMatchObject({
			name: 'env',
			url: 'http://e.test',
			token: 'hotaru_e'
		});
		expect(resolveServer(config, { HOTARU_TOKEN: 'hotaru_e' })).toMatchObject({
			name: 'a',
			token: 'hotaru_e'
		});
		expect(() => resolveServer(config, {}, 'b')).toThrow('No server named "b"');
	});
});

describe('doctor', () => {
	it('passes against a server that matches the SDK', async () => {
		const { fetch } = fakeServer();
		const { code, stdout } = await cli(['doctor', '--json'], { fetch, env: withServer });
		expect(code).toBe(0);
		const report = JSON.parse(stdout) as {
			ok: boolean;
			checks: { name: string; status: string }[];
		};
		expect(report.checks.map((c) => [c.name, c.status])).toEqual([
			['config', 'ok'],
			['server', 'ok'],
			['token', 'ok'],
			['api', 'ok'],
			['events', 'ok']
		]);
	});

	it('fails on a refused token and says what to do', async () => {
		const { fetch: base } = fakeServer();
		const fetch = (async (input: string | URL, init?: RequestInit) =>
			String(input).endsWith('/api/v1/me')
				? new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 })
				: base(input, init)) as typeof globalThis.fetch;
		const { code, stdout } = await cli(['doctor'], { fetch, env: withServer });
		expect(code).toBe(1);
		expect(stdout).toContain('✗ token   wrong or revoked: make a new one in Settings → API tokens');
	});
});
