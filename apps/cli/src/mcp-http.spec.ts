import { createClient } from '@hotaru/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMcpServer } from './mcp.ts';
import { MCP_PATH, serveMcpHttp, type RunningMcpHttp } from './mcp-http.ts';

/** The few routes the tests touch: who we are, and one page of the stream. */
const serverFetch = (async (_input: string | URL) => {
	const path = new URL(String(_input)).pathname;
	const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
	if (path === '/api/v1/me')
		return json({ user: { id: 'u1', name: 'Ada' }, auth: { method: 'token', scope: 'write' } });
	if (path === '/api/v1/stream') return json({ items: [], nextCursor: null, unreadCount: 0 });
	return json({ message: `No route ${path}` }, 404);
}) as typeof globalThis.fetch;

let running: RunningMcpHttp;
let url: string;

beforeAll(async () => {
	running = await serveMcpHttp({
		server: createMcpServer({
			client: createClient({ baseUrl: 'http://x', token: 't', fetch: serverFetch }),
			version: '9.9.9'
		}),
		port: 0
	});
	url = running.url;
});

afterAll(async () => {
	await running.close();
});

const initialize = () => ({
	jsonrpc: '2.0',
	id: 1,
	method: 'initialize',
	params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } }
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
	fetch(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});

describe('hotaru mcp --http (streamable HTTP)', () => {
	it('starts a session at initialize and serves requests on it', async () => {
		const hello = await post(initialize());
		expect(hello.status).toBe(200);
		const sid = hello.headers.get('mcp-session-id');
		expect(sid).toBeTruthy();
		const result = (await hello.json()) as {
			result: { protocolVersion: string; serverInfo: { name: string } };
		};
		expect(result.result.protocolVersion).toBe('2025-06-18');
		expect(result.result.serverInfo.name).toBe('hotaru');

		const list = await post(
			{ jsonrpc: '2.0', id: 2, method: 'tools/list' },
			{ 'mcp-session-id': sid! }
		);
		const tools = ((await list.json()) as { result: { tools: { name: string }[] } }).result.tools;
		expect(tools.map((t) => t.name)).toContain('get_stream');

		const call = await post(
			{
				jsonrpc: '2.0',
				id: 3,
				method: 'tools/call',
				params: { name: 'get_stream', arguments: {} }
			},
			{ 'mcp-session-id': sid! }
		);
		const answered = (await call.json()) as { result: { content: { text: string }[] } };
		expect(answered.result.content[0]!.text).toContain('0 unread in all.');
	});

	it('answers a notification with 202 and nothing else', async () => {
		const hello = await post(initialize());
		const sid = hello.headers.get('mcp-session-id')!;
		const note = await post(
			{ jsonrpc: '2.0', method: 'notifications/initialized' },
			{ 'mcp-session-id': sid }
		);
		expect(note.status).toBe(202);
		expect(await note.text()).toBe('');
	});

	it('refuses requests without a session it started', async () => {
		expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(404);
		expect(
			(await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'mcp-session-id': 'nope' })).status
		).toBe(404);
	});

	it('ends a session with DELETE', async () => {
		const hello = await post(initialize());
		const sid = hello.headers.get('mcp-session-id')!;
		const gone = await fetch(url, { method: 'DELETE', headers: { 'mcp-session-id': sid } });
		expect(gone.status).toBe(200);
		expect(
			(await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'mcp-session-id': sid })).status
		).toBe(404);
	});

	it('has no stream to listen on: GET is 405', async () => {
		const res = await fetch(url);
		expect(res.status).toBe(405);
		expect(res.headers.get('allow')).toContain('POST');
	});

	it('refuses a bad body, a wrong path and a browser page', async () => {
		expect((await post('not json')).status).toBe(400);
		expect((await post({ jsonrpc: '2.0', id: 1 })).status).toBe(400);
		const elsewhere = await fetch(`${url.replace(MCP_PATH, '/other')}`, {
			method: 'POST',
			body: '{}'
		});
		expect(elsewhere.status).toBe(404);
		const fromBrowser = await post(initialize(), { origin: 'https://evil.example' });
		expect(fromBrowser.status).toBe(403);
		const fromHome = await post(initialize(), { origin: `http://127.0.0.1:${running.port}` });
		expect(fromHome.status).toBe(200);
	});

	it('answers a batch with the answers, in order', async () => {
		const hello = await post(initialize());
		const sid = hello.headers.get('mcp-session-id')!;
		const batch = await post(
			[
				{ jsonrpc: '2.0', id: 1, method: 'ping' },
				{ jsonrpc: '2.0', method: 'notifications/initialized' },
				{ jsonrpc: '2.0', id: 2, method: 'nope' }
			],
			{ 'mcp-session-id': sid }
		);
		expect(batch.status).toBe(200);
		const answers = (await batch.json()) as { id: number; error?: { code: number } }[];
		expect(answers.map((a) => a.id)).toEqual([1, 2]);
		expect(answers[1]!.error!.code).toBe(-32601);
	});
});
