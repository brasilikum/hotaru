/**
 * `hotaru doctor`: why the CLI can't talk to a server (SI-559). It walks from the config to the
 * live events and says at each step what's wrong and what to do. Never prints the token.
 */
import { capabilities, HotaruApiError, type HotaruClient } from '@hotaru/sdk';
import { configMode, type ResolvedServer } from './config.ts';
import { formatDate } from './format.ts';
import { noArgs } from './options.ts';
import { isNetworkError, type Command, type Context } from './types.ts';

type Status = 'ok' | 'warn' | 'fail';
interface Check {
	name: string;
	status: Status;
	detail: string;
}

const EVENTS_TIMEOUT_MS = 5_000;
const MARK: Record<Status, string> = { ok: '✓', warn: '!', fail: '✗' };

export const doctor: Command = {
	name: 'doctor',
	summary: 'Checks the config, the server, the token and live updates, and says what to fix',
	async run(ctx) {
		noArgs(ctx);
		const checks: Check[] = [];
		let server: ResolvedServer | undefined;
		try {
			server = await ctx.server();
		} catch (error) {
			checks.push({ name: 'config', status: 'fail', detail: (error as Error).message });
		}
		if (server) await walk(ctx, server, checks);
		const ok = !checks.some((c) => c.status === 'fail');
		const width = Math.max(...checks.map((c) => c.name.length));
		ctx.out(
			{ ok, server: server ? { name: server.name, url: server.url } : null, checks },
			checks.map((c) => `${MARK[c.status]} ${c.name.padEnd(width)}  ${c.detail}`).join('\n')
		);
		return ok ? 0 : 1;
	}
};

async function walk(ctx: Context, server: ResolvedServer, checks: Check[]) {
	const push = (name: string, status: Status, detail: string) =>
		checks.push({ name, status, detail });

	if (server.from === 'env') {
		push('config', 'ok', `HOTARU_URL ${server.url}`);
	} else {
		const mode = await configMode(ctx.configPath);
		const open = mode !== null && (mode & 0o077) !== 0;
		push(
			'config',
			open ? 'warn' : 'ok',
			open
				? `${ctx.configPath} can be read by others: chmod 600 it, it holds your tokens`
				: `${server.name} (${server.url}) from ${ctx.configPath}`
		);
	}

	const client = await ctx.client();
	const started = performance.now();
	try {
		const health = await client.health();
		const ms = Math.round(performance.now() - started);
		if (health.status === 'ok') {
			push(
				'server',
				'ok',
				`healthy, ${ms} ms${health.startedAt ? `, up since ${formatDate(health.startedAt)}` : ''}`
			);
		} else {
			push('server', 'fail', 'reachable, but unhealthy (its database?): see the server logs');
			return;
		}
	} catch (error) {
		push('server', 'fail', reachFailure(server, error));
		return;
	}

	if (!server.token) {
		push(
			'token',
			'fail',
			`none for ${server.name}: hotaru server add ${server.name} ${server.url} --token-stdin, or HOTARU_TOKEN`
		);
		return;
	}
	try {
		const { user, auth } = await client.me();
		push(
			'token',
			'ok',
			`${user.username ? `@${user.username}` : user.name}, ${auth.scope ?? auth.method} scope`
		);
		if (auth.scope !== 'write') {
			push('scope', 'warn', `${auth.scope} token: star, label and send need a write token`);
		}
	} catch (error) {
		push(
			'token',
			'fail',
			error instanceof HotaruApiError && error.status === 401
				? 'wrong or revoked: make a new one in Settings → API tokens'
				: (error as Error).message
		);
		return;
	}

	push(...(await apiMatch(client)));
	push(...(await liveEvents(client)));
}

function reachFailure(server: ResolvedServer, error: unknown) {
	if (isNetworkError(error)) {
		const cause = (error as { cause?: { code?: string; message?: string } }).cause;
		return `can't reach ${server.url}${cause ? ` (${cause.code ?? cause.message})` : ''}: is it running, is the address right?`;
	}
	if (error instanceof HotaruApiError) {
		return `${server.url}/health answered HTTP ${error.status}: is this a Hotaru server?`;
	}
	return `${server.url}/health: ${(error as Error).message}. Is this a Hotaru server?`;
}

/** Whether the server has the endpoints this CLI's SDK knows, and no more. */
async function apiMatch(client: HotaruClient): Promise<[string, Status, string]> {
	let paths: Record<string, unknown>;
	try {
		paths = (await client.openApi()).paths;
	} catch (error) {
		if (error instanceof HotaruApiError && error.status === 404) {
			return ['api', 'warn', 'the server has no OpenAPI document: it is older than this CLI'];
		}
		return ['api', 'warn', `couldn't read the OpenAPI document: ${(error as Error).message}`];
	}
	const known = new Set(capabilities.map((c) => `${c.method} ${c.path}`));
	const served = new Set(
		Object.entries(paths).flatMap(([path, ops]) =>
			Object.keys(ops as object).map((method) => `${method.toUpperCase()} ${path}`)
		)
	);
	const missing = [...known].filter((op) => !served.has(op));
	const extra = [...served].filter((op) => !known.has(op));
	if (missing.length) {
		return [
			'api',
			'warn',
			`the server lacks ${missing.length} of this CLI's endpoints (${missing.slice(0, 2).join(', ')}…): update the server`
		];
	}
	if (extra.length) {
		return [
			'api',
			'warn',
			`the server has ${extra.length} endpoints this CLI doesn't know: update the CLI`
		];
	}
	return ['api', 'ok', `server and CLI agree on all ${known.size} endpoints`];
}

/** Whether live events get through: `watch` and `send` need them. Proxies may hold them back. */
async function liveEvents(client: HotaruClient): Promise<[string, Status, string]> {
	const stop = new AbortController();
	let result: [string, Status, string] = [
		'events',
		'warn',
		`no live events within ${EVENTS_TIMEOUT_MS / 1000} s: a proxy may buffer them (nginx: proxy_buffering off)`
	];
	const timer = setTimeout(() => stop.abort(), EVENTS_TIMEOUT_MS);
	await client.events({
		on: {},
		onOpen: () => {
			result = ['events', 'ok', 'the live event stream opens'];
			stop.abort();
		},
		onError: (error) => {
			result = ['events', 'fail', `the event stream failed: ${(error as Error).message}`];
			stop.abort();
		},
		signal: stop.signal
	});
	clearTimeout(timer);
	return result;
}
