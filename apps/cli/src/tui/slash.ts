/**
 * Slash commands in the prompt (SI-560): `/feed unread`, `/star 3`, `/theme day`. Numbers name the
 * rows as the stream shows them. The prompt completes the names and their arguments as you type.
 */
import type {
	AutocompleteItem,
	AutocompleteProvider,
	AutocompleteSuggestions
} from '@earendil-works/pi-tui';
import { ITEM_LABELS, type ItemLabel } from '@hotaru/sdk';
import { BACKGROUNDS, THEME_CHOICES } from './theme.ts';

export const FEED_FILTERS = ['all', 'unread', 'starred'] as const;
export type FeedFilter = (typeof FEED_FILTERS)[number];

export interface SlashCommand {
	name: string;
	args?: string;
	summary: string;
	/** The words its argument may be, for completion. */
	choices?: readonly string[];
}

export const SLASH_COMMANDS: SlashCommand[] = [
	{ name: 'feed', args: '[all|unread|starred]', summary: 'Show the stream', choices: FEED_FILTERS },
	{ name: 'search', args: '<words…>', summary: 'Search all your items' },
	{ name: 'more', summary: 'Load the next page' },
	{ name: 'open', args: '<n>', summary: 'Read a row' },
	{ name: 'star', args: '[n…]', summary: 'Star rows, or take the star back' },
	{ name: 'read', args: '[n…]', summary: 'Mark rows read' },
	{ name: 'unread', args: '[n…]', summary: 'Mark rows unread' },
	{
		name: 'label',
		args: '[n…] <signal facts hype|none>',
		summary: 'Set your labels: the ones named on, the others off',
		choices: [...ITEM_LABELS, 'none']
	},
	{ name: 'refresh', summary: 'Load the stream again, new items included' },
	{
		name: 'theme',
		args: '[auto|night|day]',
		summary: 'Night, day, or follow the terminal',
		choices: THEME_CHOICES
	},
	{
		name: 'background',
		args: '[solid|transparent]',
		summary: 'Paint the night, or keep the terminal’s own background',
		choices: BACKGROUNDS
	},
	{ name: 'chat', summary: 'The agent chat (anything you type that isn’t a command goes there)' },
	{ name: 'changes', summary: 'The changes the agent asks you to confirm' },
	{ name: 'help', summary: 'Keys and commands' },
	{ name: 'quit', summary: 'Leave' }
];

export type Parsed =
	| { kind: 'command'; name: string; args: string[] }
	| { kind: 'unknown'; name: string }
	| { kind: 'message'; text: string }
	| { kind: 'empty' };

/** What the prompt's text is: a command (by its name or a unique start of it), or a message. */
export function parse(input: string): Parsed {
	const text = input.trim();
	if (!text) return { kind: 'empty' };
	// "//" escapes a message that starts with a slash.
	if (!text.startsWith('/') || text.startsWith('//')) {
		return { kind: 'message', text: text.startsWith('//') ? text.slice(1) : text };
	}
	const [head = '', ...args] = text.slice(1).split(/\s+/);
	const name = head.toLowerCase();
	const exact = SLASH_COMMANDS.find((c) => c.name === name);
	const starts = SLASH_COMMANDS.filter((c) => c.name.startsWith(name));
	const command = exact ?? (name && starts.length === 1 ? starts[0] : undefined);
	return command ? { kind: 'command', name: command.name, args } : { kind: 'unknown', name };
}

/**
 * Row numbers from arguments: `3`, `3 5`, `3,5` or `3-5`, each 1…count. Throws a message for
 * people on anything else.
 */
export function rowNumbers(args: string[], count: number): number[] {
	const words = args.flatMap((a) => a.split(',')).filter(Boolean);
	if (!words.length) throw new Error('Which rows? Give their numbers, like 3 or 2-4.');
	const rows = new Set<number>();
	for (const word of words) {
		const range = /^(\d+)(?:-(\d+))?$/.exec(word);
		if (!range) throw new Error(`"${word}" isn't a row number.`);
		const from = Number(range[1]);
		const to = Number(range[2] ?? range[1]);
		if (from < 1 || to > count || from > to) {
			throw new Error(count ? `Rows go from 1 to ${count}.` : 'There are no rows.');
		}
		for (let n = from; n <= to; n++) rows.add(n - 1);
	}
	return [...rows];
}

/**
 * Labels from words: `signal facts`, `signal,hype`, or `none` for none. A label says what you
 * think of all three, so the ones not named are off.
 */
export function parseLabels(words: string[]): ItemLabel[] {
	const wanted = words
		.flatMap((w) => w.split(','))
		.map((w) => w.trim().toLowerCase())
		.filter(Boolean);
	if (!wanted.length) throw new Error('Which labels? signal, facts, hype, or none.');
	if (wanted.length === 1 && ['none', 'clear', 'off'].includes(wanted[0]!)) return [];
	for (const word of wanted) {
		if (!ITEM_LABELS.includes(word as ItemLabel)) {
			throw new Error(`"${word}" isn't a label. Labels: ${ITEM_LABELS.join(', ')}, or none.`);
		}
	}
	return ITEM_LABELS.filter((label) => wanted.includes(label));
}

/** Completes command names after a leading slash, and their argument words after the name. */
export const slashCompletion: AutocompleteProvider = {
	async getSuggestions(lines, cursorLine, cursorCol): Promise<AutocompleteSuggestions | null> {
		if (cursorLine !== 0) return null;
		const before = (lines[0] ?? '').slice(0, cursorCol);
		if (!before.startsWith('/') || before.startsWith('//')) return null;
		const space = before.indexOf(' ');
		if (space === -1) {
			const typed = before.slice(1).toLowerCase();
			// A whole name without arguments is done: Enter runs it rather than completing it.
			const items: AutocompleteItem[] = SLASH_COMMANDS.filter(
				(c) => c.name.startsWith(typed) && !(c.name === typed && !c.args)
			).map((c) => ({
				value: `/${c.name}${c.args ? ' ' : ''}`,
				label: `/${c.name}${c.args ? ` ${c.args}` : ''}`,
				description: c.summary
			}));
			return items.length ? { items, prefix: before } : null;
		}
		const command = SLASH_COMMANDS.find((c) => c.name === before.slice(1, space).toLowerCase());
		const word = before.slice(before.lastIndexOf(' ') + 1);
		const lower = word.toLowerCase();
		// A word typed out in full is done too.
		if (command?.choices?.includes(lower)) return null;
		const items = (command?.choices ?? [])
			.filter((choice) => choice.startsWith(lower))
			.map((choice) => ({ value: choice, label: choice }));
		return items.length ? { items, prefix: word } : null;
	},
	applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
		const line = lines[cursorLine] ?? '';
		const start = cursorCol - prefix.length;
		const next = `${line.slice(0, start)}${item.value}${line.slice(cursorCol)}`;
		const out = [...lines];
		out[cursorLine] = next;
		return { lines: out, cursorLine, cursorCol: start + item.value.length };
	}
};
