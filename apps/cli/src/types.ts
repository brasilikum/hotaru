/** What commands and the runner share (SI-559). */
import type { ParseArgsOptionsConfig } from 'node:util';
import type { HotaruClient } from '@hotaru/sdk';
import type { Config, ResolvedServer } from './config.ts';

/** Everything the CLI touches outside itself, so tests can stand in for it. */
export interface Io {
	env: NodeJS.ProcessEnv;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
	/** All of stdin, for `--token-stdin` and `send -`. */
	readStdin: () => Promise<string>;
	/** stdin line by line as it comes, for `mcp`. Ends when stdin closes. */
	stdinLines: () => AsyncIterable<string>;
	/** stdin is a terminal: nothing is piped in. */
	stdinIsTTY: boolean;
	fetch?: typeof globalThis.fetch;
	/** Aborts on Ctrl-C: `watch` and `send` stop then. */
	signal?: AbortSignal;
}

export type Values = Record<string, string | boolean | string[] | undefined>;

export interface Context {
	io: Io;
	json: boolean;
	values: Values;
	positionals: string[];
	configPath: string;
	config: () => Promise<Config>;
	/** The server, from --server, the environment or the config. */
	server: () => Promise<ResolvedServer>;
	/** A client for that server. */
	client: () => Promise<HotaruClient>;
	/**
	 * Prints one result: `data` as a JSON line with --json, else `text`. `watch` calls it once per
	 * event, which makes its --json output one JSON object per line.
	 */
	out: (data: unknown, text: string | (() => string)) => void;
	/** A note for people (progress, hints). Goes to stderr, never with --json. */
	note: (text: string) => void;
}

export interface Command {
	name: string;
	/** Arguments after the name, for the help. */
	args?: string;
	summary: string;
	/** Option lines for the help, besides the global ones. */
	help?: string;
	options?: ParseArgsOptionsConfig;
	run: (ctx: Context) => Promise<number | void>;
}

/** A mistake in how the command was called. Exit code 2. */
export class UsageError extends Error {
	override name = 'UsageError';
}

/** fetch() couldn't reach the server at all: no answer, not an HTTP error. */
export function isNetworkError(error: unknown) {
	return error instanceof TypeError && error.message === 'fetch failed';
}
