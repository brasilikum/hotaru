/**
 * `hotaru mcp`: Hotaru's tools for a local agent (SI-561), such as Pi, Claude Code or Codex, over
 * the Model Context Protocol on stdin and stdout. The agent starts it as a child process; it talks
 * to the server the CLI is set up for, with that server's token. docs/agents.md
 *
 * MCP over stdio is JSON-RPC 2.0, one message per line. A server that only offers tools needs five
 * methods, written out here, so the CLI keeps having no dependencies. stdout carries only the
 * protocol; anything for people goes to stderr.
 */
import { z } from 'zod';
import type { ApiTokenScope, HotaruClient } from '@hotaru/sdk';
import pkg from '../package.json' with { type: 'json' };
import { failureText, INSTRUCTIONS, toolsFor, type AgentTool } from './agent-tools.ts';
import { ConfigError } from './config.ts';
import { noArgs } from './options.ts';
import type { Command } from './types.ts';

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

/** Pi cuts tool results over 20 KB in the middle; ending them ourselves keeps the end readable. */
const MAX_RESULT = 16_000;

type Id = string | number;

interface Message {
	jsonrpc?: unknown;
	id?: Id | null;
	method?: unknown;
	params?: Record<string, unknown>;
}

export interface McpOptions {
	client: HotaruClient;
	version: string;
	/** Only the tools that change nothing. */
	readOnly?: boolean;
	/** One JSON-RPC message per line. */
	lines: AsyncIterable<string>;
	write: (line: string) => void;
}

/** Answers MCP requests until `lines` ends, then waits for calls still running. */
export async function serveMcp(options: McpOptions) {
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

	const send = (message: object) =>
		options.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
	const reply = (id: Id, result: object) => send({ id, result });
	const error = (id: Id | null, code: number, message: string) =>
		send({ id, error: { code, message } });

	async function handle(message: Message) {
		const id = message.id as Id;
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
	}

	const running = new Set<Promise<void>>();
	// Tool calls run one after another, in the order they came: an agent that sends "label it" and
	// "show it" in one turn reads its own change, and two `change` weights both count.
	let calls = Promise.resolve();
	for await (const line of options.lines) {
		if (!line.trim()) continue;
		let message: Message;
		try {
			message = JSON.parse(line) as Message;
		} catch {
			error(null, -32700, 'Parse error: each line must be one JSON-RPC message.');
			continue;
		}
		if (!message || typeof message !== 'object' || Array.isArray(message)) {
			error(null, -32600, 'Invalid request: send one JSON-RPC object per line.');
			continue;
		}
		// Notifications (initialized, cancelled) and answers to requests we never make: nothing to say.
		if (message.id === undefined || message.id === null || typeof message.method !== 'string')
			continue;
		const answer = () =>
			handle(message).catch((e: unknown) =>
				error(message.id as Id, -32603, `Internal error: ${(e as Error).message}`)
			);
		const task = (
			message.method === 'tools/call' ? (calls = calls.then(answer)) : answer()
		).finally(() => running.delete(task));
		running.add(task);
	}
	await Promise.all(running);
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
	summary: 'Serves Hotaru’s tools to a local agent (Pi, Claude Code, Codex…) over MCP on stdio',
	help: `  --read-only         Only the tools that look, none that change anything

An agent starts this itself. In Pi: pi mcp add hotaru -- hotaru mcp
Which tools it offers depends on the token: a read token gets only the ones that look.`,
	options: { 'read-only': { type: 'boolean' } },
	async run(ctx) {
		noArgs(ctx);
		// A missing server or token is a mistake to show at once, before the agent waits on us.
		const { token } = await ctx.server();
		if (!token) {
			throw new ConfigError(
				'This server has no token. Add one with `hotaru server add … --token-stdin`, or set HOTARU_TOKEN.'
			);
		}
		await serveMcp({
			client: await ctx.client(),
			version: pkg.version,
			readOnly: ctx.values['read-only'] === true,
			lines: ctx.io.stdinLines(),
			write: ctx.io.stdout
		});
	}
};
