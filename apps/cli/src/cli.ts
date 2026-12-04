/**
 * The command runner (SI-559): finds the command, parses its options, runs it against the chosen
 * server and prints the result. With `--json` every command prints JSON on stdout and nothing
 * else, errors included, so scripts and other agents can read it.
 */
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { createClient, HotaruApiError } from '@hotaru/sdk';
import pkg from '../package.json' with { type: 'json' };
import { commands } from './commands.ts';
import { safe } from './format.ts';
import {
	isNetworkError,
	UsageError,
	type Command,
	type Context,
	type Io,
	type Values
} from './types.ts';
import {
	ConfigError,
	configPath,
	loadConfig,
	resolveServer,
	type Config,
	type ResolvedServer
} from './config.ts';

export { UsageError, type Command, type Context, type Io } from './types.ts';

export const VERSION = pkg.version;

const globalOptions = {
	json: { type: 'boolean' },
	server: { type: 'string', short: 's' },
	help: { type: 'boolean', short: 'h' },
	version: { type: 'boolean', short: 'V' }
} satisfies ParseArgsOptionsConfig;

const GLOBAL_HELP = `Global options:
  --json             Print JSON only (errors too), for scripts and agents
  -s, --server NAME  Use this server from the config
  -h, --help         Show help
  -V, --version      Show the version`;

/** Runs the CLI with `argv` (without node and the script) and returns the exit code. */
export async function run(argv: string[], io: Io): Promise<number> {
	const json = argv.includes('--json');
	const ctx = baseContext(io, json);
	try {
		const { command, rest } = findCommand(argv);
		if (!command) {
			if (argv.includes('--version') || argv.includes('-V')) {
				ctx.out({ version: VERSION }, VERSION);
				return 0;
			}
			if (rest.length && !rest[0]!.startsWith('-')) {
				throw new UsageError(`Unknown command "${rest[0]}". See \`hotaru --help\`.`);
			}
			ctx.out({ version: VERSION, commands: commandList() }, mainHelp());
			// Asked for help (or nothing at all): fine. Options without a command: a usage mistake.
			return argv.every((a) => ['-h', '--help', 'help', '--json'].includes(a)) ? 0 : 2;
		}
		const { values, positionals } = parseOptions(command, rest);
		if (values.help) {
			ctx.out(
				{ command: command.name, args: command.args ?? '', summary: command.summary },
				commandHelp(command)
			);
			return 0;
		}
		ctx.values = values;
		ctx.positionals = positionals;
		return (await command.run(ctx)) ?? 0;
	} catch (error) {
		return fail(ctx, error);
	}
}

function baseContext(io: Io, json: boolean): Context {
	const path = configPath(io.env);
	let config: Promise<Config> | undefined;
	let server: Promise<ResolvedServer> | undefined;
	const ctx: Context = {
		io,
		json,
		values: {},
		positionals: [],
		configPath: path,
		config: () => (config ??= loadConfig(path)),
		server: () =>
			(server ??= ctx
				.config()
				.then((c) => resolveServer(c, io.env, ctx.values.server as string | undefined))),
		client: async () => {
			const { url, token } = await ctx.server();
			return createClient({ baseUrl: url, token, fetch: io.fetch });
		},
		out: (data, text) => {
			if (json) io.stdout(`${JSON.stringify(data)}\n`);
			else {
				const line = typeof text === 'function' ? text() : text;
				if (line) io.stdout(`${safe(line).replace(/\n$/, '')}\n`);
			}
		},
		note: (text) => {
			if (!json) io.stderr(`${safe(text)}\n`);
		}
	};
	return ctx;
}

/** The command is the first argument that is neither an option nor the value of --server. */
function findCommand(argv: string[]) {
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		if (arg === '--server' || arg === '-s') {
			i++;
			continue;
		}
		if (arg === '--') break;
		if (arg.startsWith('-')) continue;
		if (arg === 'help') {
			const target = argv.slice(i + 1).find((a) => !a.startsWith('-'));
			const command = commands.find((c) => c.name === target);
			if (target && !command) throw new UsageError(`Unknown command "${target}".`);
			return command
				? { command, rest: ['--help', ...argv.filter((a) => a === '--json')] }
				: { command: undefined, rest: [] };
		}
		const command = commands.find((c) => c.name === arg);
		return { command, rest: command ? [...argv.slice(0, i), ...argv.slice(i + 1)] : [arg] };
	}
	return { command: undefined, rest: [] };
}

function parseOptions(command: Command, args: string[]) {
	try {
		const { values, positionals } = parseArgs({
			args,
			options: { ...globalOptions, ...command.options },
			allowPositionals: true,
			strict: true
		});
		return { values: values as Values, positionals };
	} catch (error) {
		// parseArgs explains well, but adds advice about `--` that doesn't fit here.
		const message = (error as Error).message.split('. To specify')[0]!.replace(/\.?$/, '.');
		throw new UsageError(`${message} See \`hotaru ${command.name} --help\`.`);
	}
}

function commandList() {
	return commands.map((c) => ({ name: c.name, args: c.args ?? '', summary: c.summary }));
}

function mainHelp() {
	const width = Math.max(...commands.map((c) => c.name.length));
	return `hotaru ${VERSION}: Hotaru on the command line

Usage: hotaru <command> [options]

Commands:
${commands.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`).join('\n')}

${GLOBAL_HELP}

Servers come from the config (\`hotaru server --help\`), or HOTARU_URL and HOTARU_TOKEN.
\`hotaru <command> --help\` shows a command's options.`;
}

function commandHelp(command: Command) {
	return [
		`Usage: hotaru ${command.name}${command.args ? ` ${command.args}` : ''} [options]`,
		'',
		command.summary,
		...(command.help ? ['', 'Options:', command.help] : []),
		'',
		GLOBAL_HELP
	].join('\n');
}

interface Failure {
	code: 'usage' | 'config' | 'api' | 'network' | 'response' | 'internal';
	message: string;
	status?: number;
}

/** Prints the error (JSON on stdout with --json, else a line on stderr) and returns the exit code. */
async function fail(ctx: Context, error: unknown): Promise<number> {
	const failure = await describe(ctx, error);
	if (ctx.json) {
		ctx.io.stdout(`${JSON.stringify({ error: failure })}\n`);
	} else {
		ctx.io.stderr(`hotaru: ${safe(failure.message)}\n`);
	}
	return failure.code === 'usage' ? 2 : 1;
}

async function describe(ctx: Context, error: unknown): Promise<Failure> {
	if (error instanceof UsageError) return { code: 'usage', message: error.message };
	if (error instanceof ConfigError) return { code: 'config', message: error.message };
	if (error instanceof HotaruApiError) {
		const message = error.detail ?? error.message;
		const hint =
			error.status === 401
				? ' The token is missing, wrong or revoked: see `hotaru doctor`.'
				: error.status === 403 && !error.detail
					? ' The token may not do this.'
					: '';
		return { code: 'api', status: error.status, message: `${message}${hint}` };
	}
	if (isNetworkError(error)) {
		const server = await ctx.server().catch(() => undefined);
		const cause = (error as { cause?: { code?: string; message?: string } }).cause;
		return {
			code: 'network',
			message: `Couldn't reach ${server?.url ?? 'the server'}${cause ? ` (${cause.code ?? cause.message})` : ''}.`
		};
	}
	if (isZodError(error)) {
		return {
			code: 'response',
			message:
				"The server answered something this CLI doesn't understand. Server and CLI may be different versions: see `hotaru doctor`."
		};
	}
	if (error instanceof Error && error.name === 'AbortError') {
		return { code: 'internal', message: 'Stopped.' };
	}
	return { code: 'internal', message: error instanceof Error ? error.message : String(error) };
}

function isZodError(error: unknown) {
	return error instanceof Error && error.name === 'ZodError';
}
