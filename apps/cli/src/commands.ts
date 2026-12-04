/**
 * The commands (SI-559), in the order `hotaru --help` lists them. Each prints through `ctx.out`,
 * so `--json` works the same everywhere: the SDK's response as it came, or a small object where a
 * command does several calls.
 */
import { ITEM_LABELS, streamSort, type ItemLabel, type StreamSort } from '@hotaru/sdk';
import { send } from './send.ts';
import { doctor } from './doctor.ts';
import { mcp } from './mcp.ts';
import { formatDate, itemBlock, itemLine, plural, searchBlock, table } from './format.ts';
import { server } from './server.ts';
import { date, int, noArgs, oneOf, share, str } from './options.ts';
import { UsageError, type Command } from './types.ts';
import { tui } from './tui/command.ts';
import { watch } from './watch.ts';

const status: Command = {
	name: 'status',
	summary: 'The server, your account, the token and how many items are unread',
	async run(ctx) {
		const { name, url } = await ctx.server();
		const client = await ctx.client();
		const [health, me, stream] = await Promise.all([
			client.health(),
			client.me(),
			client.stream({ unread: true, limit: 1 })
		]);
		const data = {
			server: { name, url },
			health,
			user: me.user,
			auth: me.auth,
			unread: stream.unreadCount
		};
		ctx.out(data, () =>
			table([
				['Server', `${name} (${url})`],
				[
					'Health',
					health.status === 'ok'
						? `ok${health.startedAt ? `, up since ${formatDate(health.startedAt)}` : ''}`
						: 'error'
				],
				['User', me.user.username ? `${me.user.name} (@${me.user.username})` : me.user.name],
				['Token', me.auth.scope ? `${me.auth.scope} scope` : me.auth.method],
				['Unread', String(stream.unreadCount)]
			])
		);
		return health.status === 'ok' ? 0 : 1;
	}
};

const scoreOptions = {
	'min-signal': { type: 'string' },
	'min-facts': { type: 'string' },
	'max-hype': { type: 'string' }
} as const;

const feed: Command = {
	name: 'feed',
	summary: 'Your stream, newest first: one line per item with its ID',
	help: `  -u, --unread        Only unread items
  --starred           Starred items instead, most recently starred first
  --filtered          Items the AI gate filtered out instead
  --sort ORDER        ${streamSort.options.join(', ')} (default newest)
  -n, --limit N       Items per page, 1–100 (default 30)
  --cursor C          The next page: the cursor the last page printed
  --tag ID            Only items of sources with this tag
  --keyword ID        Only items with this keyword
  --topic ID          Only items with a keyword in this topic
  --min-signal 0–1    Only items with at least this Signal (also --min-facts, --max-hype)
  -l, --long          Each item's link and summary too`,
	options: {
		unread: { type: 'boolean', short: 'u' },
		starred: { type: 'boolean' },
		filtered: { type: 'boolean' },
		sort: { type: 'string' },
		limit: { type: 'string', short: 'n' },
		cursor: { type: 'string' },
		tag: { type: 'string' },
		keyword: { type: 'string' },
		topic: { type: 'string' },
		long: { type: 'boolean', short: 'l' },
		...scoreOptions
	},
	async run(ctx) {
		noArgs(ctx);
		const v = ctx.values;
		const sort =
			v.sort === undefined ? undefined : oneOf<StreamSort>('sort', v.sort, streamSort.options);
		const page = await (
			await ctx.client()
		).stream({
			unread: v.unread === true,
			starred: v.starred === true,
			filtered: v.filtered === true,
			sort,
			limit: int(v.limit, 'limit', 1, 100),
			cursor: str(v.cursor),
			tag: str(v.tag),
			keyword: str(v.keyword),
			topic: str(v.topic),
			minSignal: share(v['min-signal'], 'min-signal'),
			minFacts: share(v['min-facts'], 'min-facts'),
			maxHype: share(v['max-hype'], 'max-hype')
		});
		ctx.out(page, () =>
			page.items.length
				? page.items.map(v.long ? itemBlock : itemLine).join(v.long ? '\n\n' : '\n')
				: 'Nothing here.'
		);
		ctx.note(
			[
				`${page.unreadCount} unread`,
				page.nextCursor ? `next page: --cursor ${page.nextCursor}` : ''
			]
				.filter(Boolean)
				.join(' · ')
		);
	}
};

const search: Command = {
	name: 'search',
	args: '<words…>',
	summary: 'Searches all your items, best match first',
	help: `  --source ID         Only this source
  --type TYPE         article or video
  --from DATE         Published on or after (2026-11-01 or a full ISO time)
  --to DATE           Published before
  --starred           Only starred items
  --unread / --read   Only unread, or only read items
  --newest            Newest first instead of best match
  -n, --limit N       Results per page, 1–100 (default 30)
  --offset N          Skip this many: the offset the last page printed`,
	options: {
		source: { type: 'string' },
		type: { type: 'string' },
		from: { type: 'string' },
		to: { type: 'string' },
		starred: { type: 'boolean' },
		unread: { type: 'boolean' },
		read: { type: 'boolean' },
		newest: { type: 'boolean' },
		limit: { type: 'string', short: 'n' },
		offset: { type: 'string' }
	},
	async run(ctx) {
		const q = ctx.positionals.join(' ').trim();
		if (!q) throw new UsageError('Search for what? `hotaru search <words…>`');
		const v = ctx.values;
		if (v.read && v.unread) throw new UsageError('Pick --read or --unread, not both.');
		const result = await (
			await ctx.client()
		).search({
			q,
			source: str(v.source),
			type: v.type === undefined ? undefined : oneOf('type', v.type, ['article', 'video'] as const),
			from: date(v.from, 'from'),
			to: date(v.to, 'to'),
			starred: v.starred ? true : undefined,
			read: v.read ? true : v.unread ? false : undefined,
			sort: v.newest ? 'newest' : undefined,
			limit: int(v.limit, 'limit', 1, 100),
			offset: int(v.offset, 'offset', 0, 10_000)
		});
		ctx.out(result, () =>
			result.results.length ? result.results.map(searchBlock).join('\n') : 'No matches.'
		);
		if (result.nextOffset !== null) ctx.note(`More: --offset ${result.nextOffset}`);
	}
};

const star: Command = {
	name: 'star',
	args: '<item-id…>',
	summary: 'Stars items, or takes the star back with --remove',
	help: '  -r, --remove        Unstar instead',
	options: { remove: { type: 'boolean', short: 'r' } },
	async run(ctx) {
		const ids = ctx.positionals;
		if (!ids.length)
			throw new UsageError('Which items? `hotaru star <item-id…>` (IDs from `hotaru feed`)');
		const starred = ctx.values.remove !== true;
		const client = await ctx.client();
		for (const id of ids) await client.updateItem(id, { starred });
		ctx.out(
			{ starred, itemIds: ids },
			`${starred ? 'Starred' : 'Unstarred'} ${plural(ids.length, 'item')}.`
		);
	}
};

const label: Command = {
	name: 'label',
	args: '<item-id> [signal] [facts] [hype]',
	summary: 'Shows an item’s labels, or sets them: the labels you name are on, the others off',
	help: '  --clear             Take all labels off',
	options: { clear: { type: 'boolean' } },
	async run(ctx) {
		const [id, ...names] = ctx.positionals;
		if (!id) throw new UsageError('Which item? `hotaru label <item-id> [signal] [facts] [hype]`');
		const clear = ctx.values.clear === true;
		if (clear && names.length) throw new UsageError('Name labels or use --clear, not both.');
		const client = await ctx.client();
		if (!clear && !names.length) {
			const item = await client.item(id);
			ctx.out({ itemId: id, labels: item.labels }, labelText(item.labels));
			return;
		}
		const labels = clear ? [] : parseLabels(names);
		await client.updateItem(id, { labels });
		ctx.out({ itemId: id, labels }, labelText(labels));
	}
};

function parseLabels(names: string[]): ItemLabel[] {
	const wanted = names.flatMap((name) => name.split(',')).map((name) => name.trim().toLowerCase());
	for (const name of wanted) {
		if (!ITEM_LABELS.includes(name as ItemLabel)) {
			throw new UsageError(`"${name}" isn't a label. Labels: ${ITEM_LABELS.join(', ')}.`);
		}
	}
	return ITEM_LABELS.filter((l) => wanted.includes(l));
}

const labelText = (labels: readonly ItemLabel[]) =>
	labels.length ? `Labels: ${labels.join(', ')}` : 'No labels.';

/** Every command; `hotaru help` and the runner read it. */
export const commands: Command[] = [
	status,
	feed,
	search,
	star,
	label,
	send,
	watch,
	tui,
	mcp,
	doctor,
	server
];
