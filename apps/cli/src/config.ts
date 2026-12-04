/**
 * The servers the CLI knows (SI-559): a name for each, its address and an API token, and which
 * one to use when no `--server` says. Kept in one JSON file, readable only by you (mode 0600),
 * because it holds the tokens.
 */
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface ServerConfig {
	url: string;
	token?: string;
}

/** How `hotaru tui` looks (SI-560); `/theme` and `/background` keep the choice here. */
export interface TuiConfig {
	theme?: 'auto' | 'night' | 'day';
	background?: 'solid' | 'transparent';
}

export interface Config {
	/** The server used when no `--server` or HOTARU_SERVER names one. */
	default?: string;
	servers: Record<string, ServerConfig>;
	tui?: TuiConfig;
}

/** Where the config lives: HOTARU_CONFIG, else the platform's config folder. */
export function configPath(env: NodeJS.ProcessEnv, platform = process.platform) {
	if (env.HOTARU_CONFIG) return env.HOTARU_CONFIG;
	if (platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'hotaru', 'config.json');
	const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config');
	return join(base, 'hotaru', 'config.json');
}

export class ConfigError extends Error {
	override name = 'ConfigError';
}

/** The config at `path`; an empty one when there is no file yet. */
export async function loadConfig(path: string): Promise<Config> {
	let text: string;
	try {
		text = await readFile(path, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { servers: {} };
		throw error;
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new ConfigError(`${path} isn't valid JSON.`);
	}
	if (!isConfig(value)) {
		throw new ConfigError(
			`${path} should hold { "default": "…", "servers": { "<name>": { "url": "…", "token": "…" } } }.`
		);
	}
	return value;
}

function isConfig(value: unknown): value is Config {
	if (!value || typeof value !== 'object') return false;
	const { default: name, servers, tui } = value as Record<string, unknown>;
	if (name !== undefined && typeof name !== 'string') return false;
	if (tui !== undefined && !isTuiConfig(tui)) return false;
	if (!servers || typeof servers !== 'object') return false;
	return Object.values(servers).every(
		(server) =>
			!!server &&
			typeof server === 'object' &&
			typeof (server as ServerConfig).url === 'string' &&
			['string', 'undefined'].includes(typeof (server as ServerConfig).token)
	);
}

function isTuiConfig(value: unknown): value is TuiConfig {
	if (!value || typeof value !== 'object') return false;
	const { theme, background } = value as Record<string, unknown>;
	return (
		[undefined, 'auto', 'night', 'day'].includes(theme as string) &&
		[undefined, 'solid', 'transparent'].includes(background as string)
	);
}

/** Writes the config readable only by you. Writes a new file and renames it, so a crash keeps the old one. */
export async function saveConfig(path: string, config: Config) {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(config, null, '\t')}\n`, { mode: 0o600 });
	await rename(temp, path);
	await chmod(path, 0o600);
}

/** The file's permission bits, or null when there is no file. */
export async function configMode(path: string) {
	try {
		return (await stat(path)).mode & 0o777;
	} catch {
		return null;
	}
}

export interface ResolvedServer {
	/** The config's name for it, or `env` for HOTARU_URL. */
	name: string;
	url: string;
	token?: string;
	/** Where the address came from, for `doctor`. */
	from: 'env' | 'config';
}

/**
 * The server to talk to. HOTARU_URL (with HOTARU_TOKEN) wins, for scripts and containers that
 * have no config file. Otherwise `--server`, HOTARU_SERVER, the config's default, or its only
 * server. HOTARU_TOKEN also replaces a configured server's token.
 */
export function resolveServer(
	config: Config,
	env: NodeJS.ProcessEnv,
	name?: string
): ResolvedServer {
	if (env.HOTARU_URL && !name) {
		return { name: 'env', url: env.HOTARU_URL, token: env.HOTARU_TOKEN || undefined, from: 'env' };
	}
	const names = Object.keys(config.servers);
	const wanted =
		name ?? env.HOTARU_SERVER ?? config.default ?? (names.length === 1 ? names[0] : undefined);
	if (!wanted) {
		throw new ConfigError(
			names.length
				? `Several servers and no default. Pick one with --server (${names.join(', ')}) or \`hotaru server use <name>\`.`
				: 'No server yet. Add one: `hotaru server add <name> <url> --token-stdin`, or set HOTARU_URL and HOTARU_TOKEN.'
		);
	}
	const server = config.servers[wanted];
	if (!server) {
		throw new ConfigError(
			`No server named "${wanted}".${names.length ? ` Known: ${names.join(', ')}.` : ''}`
		);
	}
	return {
		name: wanted,
		url: server.url,
		token: env.HOTARU_TOKEN || server.token,
		from: 'config'
	};
}

/** A server address as the config keeps it: http(s), no trailing slash. */
export function normalizeUrl(url: string) {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new ConfigError(`"${url}" isn't a URL. Write it with http:// or https://.`);
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new ConfigError(`"${url}" should start with http:// or https://.`);
	}
	return parsed.href.replace(/\/+$/, '');
}
