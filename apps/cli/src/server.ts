/**
 * `hotaru server`: the servers in the config (SI-559), such as your laptop and your VPS. Tokens
 * are written to the config and never printed.
 */
import { normalizeUrl, saveConfig, type Config } from './config.ts';
import { str } from './options.ts';
import { UsageError, type Command, type Context } from './types.ts';

export const server: Command = {
	name: 'server',
	args: '[list | add <name> <url> | use <name> | remove <name>]',
	summary: 'Lists, adds, picks or removes the servers you talk to',
	help: `  --token TOKEN       add: the API token (it lands in your shell history; prefer --token-stdin)
  --token-stdin       add: read the token from stdin
  --default           add: make it the default server

Tokens: Settings → API tokens in the web app. The config: HOTARU_CONFIG, else
~/.config/hotaru/config.json (mode 0600).`,
	options: {
		token: { type: 'string' },
		'token-stdin': { type: 'boolean' },
		default: { type: 'boolean' }
	},
	async run(ctx) {
		const [action = 'list', ...args] = ctx.positionals;
		switch (action) {
			case 'list':
				return list(ctx, args);
			case 'add':
				return add(ctx, args);
			case 'use':
				return use(ctx, args);
			case 'remove':
			case 'rm':
				return remove(ctx, args);
			default:
				throw new UsageError(`Unknown action "${action}": list, add, use or remove.`);
		}
	}
};

/** The servers without their tokens: only whether one is set. */
function publicServers(config: Config) {
	return Object.entries(config.servers).map(([name, s]) => ({
		name,
		url: s.url,
		token: !!s.token,
		default: name === config.default
	}));
}

async function list(ctx: Context, args: string[]) {
	if (args.length) throw new UsageError('`hotaru server list` takes no arguments.');
	const config = await ctx.config();
	const servers = publicServers(config);
	ctx.out({ default: config.default ?? null, servers, config: ctx.configPath }, () =>
		servers.length
			? servers
					.map(
						(s) => `${s.default ? '*' : ' '} ${s.name}  ${s.url}${s.token ? '' : '  (no token)'}`
					)
					.join('\n')
			: `No servers yet. Add one: hotaru server add <name> <url> --token-stdin`
	);
}

async function add(ctx: Context, args: string[]) {
	const [name, url, ...extra] = args;
	if (!name || !url || extra.length) {
		throw new UsageError('`hotaru server add <name> <url> [--token-stdin | --token TOKEN]`');
	}
	if (!/^[\w.-]{1,40}$/.test(name)) {
		throw new UsageError('A server name is letters, digits, dots, dashes and underscores.');
	}
	if (ctx.values.token && ctx.values['token-stdin']) {
		throw new UsageError('Pick --token or --token-stdin, not both.');
	}
	const token = ctx.values['token-stdin']
		? (await ctx.io.readStdin()).trim()
		: str(ctx.values.token);
	if (ctx.values['token-stdin'] && !token) throw new UsageError('No token on stdin.');
	if (token && !token.startsWith('hotaru_')) {
		throw new UsageError('That isn’t a Hotaru API token: they start with hotaru_.');
	}
	const config = await ctx.config();
	const existed = name in config.servers;
	config.servers[name] = {
		url: normalizeUrl(url),
		// Adding it again without a token keeps the one it had.
		...((token ?? config.servers[name]?.token)
			? { token: token ?? config.servers[name]?.token }
			: {})
	};
	if (ctx.values.default || !config.default || !(config.default in config.servers)) {
		config.default = name;
	}
	await saveConfig(ctx.configPath, config);
	const saved = publicServers(config).find((s) => s.name === name)!;
	ctx.out(saved, `${existed ? 'Updated' : 'Added'} ${name}${saved.default ? ' (default)' : ''}.`);
	if (!saved.token) ctx.note('No token yet: add it with --token-stdin, or set HOTARU_TOKEN.');
}

async function use(ctx: Context, args: string[]) {
	const [name, ...extra] = args;
	if (!name || extra.length) throw new UsageError('`hotaru server use <name>`');
	const config = await ctx.config();
	if (!(name in config.servers)) {
		throw new UsageError(`No server named "${name}". \`hotaru server list\` shows them.`);
	}
	config.default = name;
	await saveConfig(ctx.configPath, config);
	ctx.out({ default: name }, `${name} is the default now.`);
}

async function remove(ctx: Context, args: string[]) {
	const [name, ...extra] = args;
	if (!name || extra.length) throw new UsageError('`hotaru server remove <name>`');
	const config = await ctx.config();
	if (!(name in config.servers)) {
		throw new UsageError(`No server named "${name}". \`hotaru server list\` shows them.`);
	}
	delete config.servers[name];
	if (config.default === name) {
		const rest = Object.keys(config.servers);
		config.default = rest.length === 1 ? rest[0] : undefined;
	}
	await saveConfig(ctx.configPath, config);
	ctx.out(
		{ removed: name, default: config.default ?? null },
		`Removed ${name}.${config.default ? ` ${config.default} is the default.` : ''}`
	);
}
