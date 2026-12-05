/**
 * `hotaru mcp --http`: the same tools as `hotaru mcp`, over the Model Context Protocol's
 * streamable HTTP transport (2025-03-26 and later): one JSON-RPC message per request body,
 * answered as JSON, with a session id the client sends back. Nothing streams back to the client:
 * GET answers 405, which the transport allows for a server that offers no server-initiated
 * messages. A client on this machine points at the URL it prints, e.g.
 * http://127.0.0.1:3317/mcp. docs/agents.md
 *
 * Bound to 127.0.0.1 by default, so only this machine can reach it: the endpoint carries the
 * CLI's token's powers without a password of its own. A browser page must not reach it either,
 * so a request from an Origin that isn't localhost is refused.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Answer, Message, McpServer } from './mcp.ts';

/** The URL path the server answers on. */
export const MCP_PATH = '/mcp';

/** Largest request body: tool arguments are small; this is a backstop, not a limit on use. */
const MAX_BODY = 1_000_000;

export interface McpHttpOptions {
	server: McpServer;
	/** Default 127.0.0.1: only this machine. */
	host?: string;
	/** Default 3317. 0 picks a free port; `port` in the result says which. */
	port?: number;
	/** For the server's own lines, such as a failed request. */
	log?: (message: string) => void;
}

export interface RunningMcpHttp {
	/** The URL a client connects to, session and all. */
	url: string;
	port: number;
	/** Stops listening and waits for the requests still running. */
	close: () => Promise<void>;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

/** Whether an Origin header may talk to a localhost server: its own host, or none at all. */
function originAllowed(origin: string, port: number) {
	try {
		const url = new URL(origin);
		return (
			LOCAL_HOSTS.has(url.hostname) &&
			(url.port === '' || Number(url.port) === port || url.protocol === 'file:')
		);
	} catch {
		return false;
	}
}

async function readBody(request: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		size += (chunk as Buffer).length;
		if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks).toString('utf8');
}

function json(
	res: ServerResponse,
	status: number,
	body: unknown,
	headers: Record<string, string> = {}
) {
	const text = JSON.stringify(body);
	res.writeHead(status, {
		'content-type': 'application/json',
		'content-length': Buffer.byteLength(text),
		...headers
	});
	res.end(text);
}

const rpcError = (id: null, code: number, message: string): Answer => ({
	jsonrpc: '2.0',
	id,
	error: { code, message }
});

/** One message of a request body: an object with a method, or nothing useful. */
function asMessage(value: unknown): Message | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const message = value as Message;
	return typeof message.method === 'string' ? message : null;
}

export async function serveMcpHttp(options: McpHttpOptions): Promise<RunningMcpHttp> {
	const { server: mcp } = options;
	const log = options.log ?? (() => {});
	/** Sessions this server started: the id goes out with the initialize answer. */
	const sessions = new Set<string>();
	/** Where it listens, for the Origin check. Set once it has. */
	let actualPort = options.port ?? 3317;

	async function post(request: IncomingMessage, res: ServerResponse) {
		let body: string;
		try {
			body = await readBody(request);
		} catch (e) {
			return json(
				res,
				(e as { status?: number }).status ?? 400,
				rpcError(null, -32700, String((e as Error).message))
			);
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(body);
		} catch {
			return json(
				res,
				400,
				rpcError(null, -32700, 'Parse error: the body must be one JSON-RPC message.')
			);
		}
		const batch = Array.isArray(parsed);
		const values: unknown[] = batch ? (parsed as unknown[]) : [parsed];
		const messages: Message[] = [];
		for (const value of values) {
			const message = asMessage(value);
			if (!message)
				return json(
					res,
					400,
					rpcError(null, -32600, 'Invalid request: send one JSON-RPC object per request.')
				);
			messages.push(message);
		}
		const isInit = (m: Message) => m.method === 'initialize';
		// Everything but initialize belongs to a session this server started.
		if (!messages.some(isInit)) {
			const sid = request.headers['mcp-session-id'];
			if (typeof sid !== 'string' || !sessions.has(sid)) {
				log('refused a request without a session: send initialize first.');
				return json(res, 404, rpcError(null, -3203, 'No such session: call initialize first.'));
			}
		}
		const answers: Answer[] = [];
		for (const message of messages) {
			const answer = await mcp.handle(message);
			if (answer) answers.push(answer);
		}
		const headers: Record<string, string> = {};
		if (messages.some(isInit)) {
			const sid = randomUUID();
			sessions.add(sid);
			headers['mcp-session-id'] = sid;
		}
		if (!answers.length) {
			// Only notifications: nothing to answer.
			res.writeHead(202, headers);
			return res.end();
		}
		return json(res, 200, batch ? answers : answers[0], headers);
	}

	const server: Server = createServer((request, res) => {
		void (async () => {
			const url = new URL(request.url ?? '/', 'http://localhost');
			const origin = request.headers.origin;
			if (url.pathname !== MCP_PATH) return json(res, 404, { error: `Use ${MCP_PATH}.` });
			if (typeof origin === 'string' && !originAllowed(origin, actualPort)) {
				log(`refused a request from origin ${origin}.`);
				return json(res, 403, { error: 'Only pages of this machine may connect.' });
			}
			if (request.method === 'POST') return post(request, res);
			if (request.method === 'DELETE') {
				const sid = request.headers['mcp-session-id'];
				if (typeof sid !== 'string' || !sessions.has(sid))
					return json(res, 404, { error: 'No such session.' });
				sessions.delete(sid);
				res.writeHead(200);
				return res.end();
			}
			// No server-initiated messages, so no stream to listen on: the transport allows 405.
			res.writeHead(405, { allow: 'POST, DELETE' });
			return res.end();
		})().catch((e: unknown) => {
			log(`request failed: ${(e as Error).message}`);
			if (!res.headersSent) json(res, 500, rpcError(null, -32603, 'Internal error.'));
			else res.end();
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port ?? 3317, options.host ?? '127.0.0.1', resolve);
	});
	const address = server.address() as AddressInfo;
	actualPort = address.port;
	return {
		url: `http://${address.address.includes(':') ? `[${address.address}]` : address.address}:${address.port}${MCP_PATH}`,
		port: address.port,
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				// Nothing should still be held open; don't wait for idle keep-alive sockets.
				server.closeIdleConnections?.();
			})
	};
}
