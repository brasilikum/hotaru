/**
 * `hotaru mcp`: Hotaru's tools for a local agent (SI-561), such as Pi, Claude Code or Codex, over
 * the Model Context Protocol. Two transports: on stdin and stdout, which the agent starts as a
 * child process, and over streamable HTTP (`--http`, mcp-http.ts), which anything on this machine
 * can reach. Either way it talks to the server the CLI is set up for, with that server's token.
 * docs/agents.md
 *
 * MCP is JSON-RPC 2.0. On stdio it is one message per line; over HTTP each request is one message
 * in the body. A server that only offers tools needs five methods, written out here, so the CLI
 * keeps having no dependencies. On stdio, stdout carries only the protocol; anything for people
 * goes to stderr.
 */
import { z } from 'zod';
import type { ApiTokenScope, HotaruClient } from '@hotaru/sdk';
import pkg from '../package.json' with { type: 'json' };
import { failureText, INSTRUCTIONS, toolsFor, type AgentTool } from './agent-tools.ts';
import { ConfigError } from './config.ts';
import { serveMcpHttp } from './mcp-http.ts';
import { noArgs } from './options.ts';
import { UsageError, type Command } from './types.ts';

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

/** Pi cuts tool results over 20 KB in the middle; ending them ourselves keeps the end readable. */
const MAX_RESULT = 16_000;

type Id = string | number;

export interface Message {
	jsonrpc?: unknown;
	id?: Id | null;
	method?: unknown;
	params?: Record<string, unknown>;
}

/** One JSON-RPC answer: a result, or an error. */
export interface Answer {
	jsonrpc: '2.0';
	id: Id | null;
	result?: object;
	error?: { code: number; message: string };
}

export interface McpServerOptions {
	client: HotaruClient;
	version: string;
	/** Only the tools that change nothing. */
	readOnly?: boolean;
}

export interface McpServer {
	/**
	 * The answer to one request message, or null when there is nothing to say (a notification, or
	 * an answer to a request we never made). Tool calls run one after another, in the order they
	 * came; the rest answer at once.
	 */
	handle(message: Message): Promise<Answer | null>;
	/** Resolves when the tool calls still running are done. */
	idle(): Promise<void>;
}

/**
 * The MCP server behind a transport: the methods, the tools for the token's scope, and the order
 * tool calls run in. An agent that sends "label it" and "show it" in one turn reads its own
 * change, and two `change` weights both count.
 */
export function createMcpServer(options: McpServerOptions): McpServer {
	const { client } = options;
	let scope: Promise<ApiTokenScope | null> | undefined;
	// Asked once: the token's scope decides which tools are offered. Unknown: all; the server checks.
	const tools = async (): Promise<readonly AgentTool[]> => {
		scope ??= client.me().then(
			(me) => me.auth.scope ?? null,
			() => null
		);
		return toolsFor(await scope, options.readOnly);
	};

	const reply = (id: Id, result: object): Answer => ({ jsonrpc: '2.0', id, result });
	const error = (id: Id | null, code: number, message: string): Answer => ({
		jsonrpc: '2.0',
		id,
		error: { code, message }
	});

	async function answer(message: Message): Promise<Answer | null> {
		const id = message.id as Id;
		try {
			switch (message.method) {
				case 'initialize': {
					const asked = message.params?.protocolVersion;
					return reply(id, {
						protocolVersion: PROTOCOL_VERSIONS.includes(asked as string)
							? asked
							: PROTOCOL_VERSIONS[0],
						capabilities: { tools: { listChanged: false } },
						serverInfo: { name: 'hotaru', title: 'Hotaru', version: options.version },
						instructions: INSTRUCTIONS
					});
				}
				case 'ping':
					return reply(id, {});
				case 'tools/list':
					return reply(id, {
						tools: (await tools()).map((t) => ({
							name: t.name,
							title: t.annotations.title,
							description: t.description,
							inputSchema: inputSchema(t),
							annotations: t.annotations
						}))
					});
				case 'tools/call': {
					const name = message.params?.name;
					const found = (await tools()).find((t) => t.name === name);
					if (!found) return error(id, -32602, `Unknown tool: ${String(name)}`);
					return reply(id, await call(client, found, message.params?.arguments ?? {}));
				}
				default:
					return error(id, -32601, `Method not found: ${String(message.method)}`);
			}
		} catch (e) {
			return error(id, -32603, `Internal error: ${(e as Error).message}`);
		}
	}

	const running = new Set<Promise<Answer | null>>();
	let calls: Promise<Answer | null> = Promise.resolve(null);
	return {
		handle(message) {
			// Notifications and answers to requests we never made: nothing to say.
			if (message.id === undefined || message.id === null) return Promise.resolve(null);
			const task =
				message.method === 'tools/call'
					? (calls = calls.then(() => answer(message)))
					: answer(message);
			const wrapped = task.finally(() => running.delete(wrapped));
			running.add(wrapped);
			return wrapped;
		},
		async idle() {
			await Promise.all([...running]);
			await calls;
		}
	};
}

export interface McpOptions extends McpServerOptions {
	/** One JSON-RPC message per line. */
	lines: AsyncIterable<string>;
	write: (line: string) => void;
}

/** Answers MCP requests on stdin until `lines` ends, then waits for calls still running. */
export async function serveMcp(options: McpOptions) {
	const server = createMcpServer(options);
	const send = (message: Answer) => options.write(`${JSON.stringify(message)}\n`);
	for await (const line of options.lines) {
		if (!line.trim()) continue;
		let message: Message;
		try {
			message = JSON.parse(line) as Message;
		} catch {
			send({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32700, message: 'Parse error: each line must be one JSON-RPC message.' }
			});
			continue;
		}
		if (!message || typeof message !== 'object' || Array.isArray(message)) {
			send({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32600, message: 'Invalid request: send one JSON-RPC object per line.' }
			});
			continue;
		}
		// Notifications (initialized, cancelled) and answers to requests we never make: nothing to say.
		if (message.id === undefined || message.id === null || typeof message.method !== 'string')
			continue;
		void server.handle(message).then((answer) => {
			if (answer) send(answer);
		});
	}
	await server.idle();
}

const schemas = new Map<AgentTool, object>();

/** The tool's arguments as JSON Schema, from its zod schema. */
export function inputSchema(tool: AgentTool) {
	let schema = schemas.get(tool);
	if (!schema) {
		const json = z.toJSONSchema(tool.args, { io: 'input', unrepresentable: 'any' }) as Record<
			string,
			unknown
		>;
		delete json.$schema;
		schemas.set(tool, (schema = json));
	}
	return schema;
}

/** Runs a tool. A mistake or a refusal is a result with isError, for the agent to read and fix. */
async function call(client: HotaruClient, tool: AgentTool, args: unknown) {
	const parsed = tool.args.safeParse(args);
	if (!parsed.success) {
		const problems = parsed.error.issues.map(
			(i) => `${i.path.join('.') || 'arguments'}: ${i.message}`
		);
		return {
			content: [{ type: 'text', text: `Wrong arguments: ${problems.join('; ')}` }],
			isError: true
		};
	}
	try {
		let text = await tool.run(client, parsed.data as never);
		if (text.length > MAX_RESULT) text = `${text.slice(0, MAX_RESULT)}\n… (cut: ask for fewer)`;
		return { content: [{ type: 'text', text }] };
	} catch (e) {
		return { content: [{ type: 'text', text: failureText(e) }], isError: true };
	}
}

export const mcp: Command = {
	name: 'mcp',
	summary:
		'Serves Hotaru’s tools to a local agent (Pi, Claude Code, Codex…) over MCP, on stdio or HTTP',
	help: `  --read-only         Only the tools that look, none that change anything
  --http              Serve over streamable HTTP instead of stdio
  --port N            The port for --http: 0–65535, default 3317, 0 picks a free one
  --host ADDR         The address for --http, default 127.0.0.1 (only this machine)

An agent starts this itself. In Pi: pi mcp add hotaru -- hotaru mcp
Over HTTP, point the agent at http://127.0.0.1:3317/mcp instead.
Which tools it offers depends on the token: a read token gets only the ones that look.`,
	options: {
		'read-only': { type: 'boolean' },
		http: { type: 'boolean' },
		port: { type: 'string' },
		host: { type: 'string' }
	},
	async run(ctx) {
		noArgs(ctx);
		// A missing server or token is a mistake to show at once, before the agent waits on us.
		const { token } = await ctx.server();
		if (!token) {
			throw new ConfigError(
				'This server has no token. Add one with `hotaru server add … --token-stdin`, or set HOTARU_TOKEN.'
			);
		}
		const shared = {
			client: await ctx.client(),
			version: pkg.version,
			readOnly: ctx.values['read-only'] === true
		};
		if (ctx.values.http === true) {
			const port = ctx.values.port === undefined ? 3317 : Number(ctx.values.port);
			if (!Number.isInteger(port) || port < 0 || port > 65_535)
				throw new UsageError('--port wants a number, 0–65535.');
			const host =
				typeof ctx.values.host === 'string' && ctx.values.host !== ''
					? ctx.values.host
					: '127.0.0.1';
			const running = await serveMcpHttp({
				server: createMcpServer(shared),
				host,
				port,
				log: (message) => ctx.io.stderr(`${message}\n`)
			});
			ctx.io.stderr(`hotaru mcp: listening on ${running.url}, Ctrl-C to stop.\n`);
			// Until Ctrl-C: the server keeps the process alive on its own.
			await new Promise<void>((resolve) => {
				ctx.io.signal?.addEventListener('abort', () => void running.close().then(resolve), {
					once: true
				});
			});
			return;
		}
		await serveMcp({
			...shared,
			lines: ctx.io.stdinLines(),
			write: ctx.io.stdout
		});
	}
};
