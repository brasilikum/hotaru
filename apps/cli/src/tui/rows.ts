/**
 * The stream as rows (SI-560), like the web's list view in a terminal: a number to name the item
 * in slash commands, unread ● and starred ★, the title, the source, the three score bars and the
 * age. Read titles step down to ink-2 (read state is ink, not light), the star is lantern, and the
 * selected row carries the one firefly light at its edge.
 */
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import type { StreamItem } from '@hotaru/sdk';
import { safe } from '../format.ts';
import type { Theme, Token } from './theme.ts';

/** Cells per score bar; "Signal" is the widest heading over them. */
export const BAR = 6;
const SCORES = [
	['signal', 'Signal', 'firefly-line'],
	['facts', 'Facts', 'ink-2'],
	['hype', 'Hype', 'lantern']
] as const satisfies readonly (readonly [keyof StreamItem, string, Token])[];
/** Narrower than this, the rows leave the score bars out. */
export const SCORES_MIN_WIDTH = 88;
const AGE = 5;
const SOURCE_MAX = 18;

/** A score bar: `value` (0–1) of BAR cells in `fill`, the rest on the night-4 track. */
export function scoreBar(theme: Theme, value: number | null, fill: Token) {
	if (value === null) return ' '.repeat(BAR);
	const on = Math.round(Math.min(1, Math.max(0, value)) * BAR);
	return theme.fg(fill, '━'.repeat(on)) + theme.fg('night-4', '━'.repeat(BAR - on));
}

/** How long ago, in a few characters: now, 5m, 3h, 2d, 3w, then the date. */
export function age(iso: string, now = Date.now()) {
	const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
	if (minutes < 1) return 'now';
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	if (days < 14) return `${days}d`;
	if (days < 56) return `${Math.floor(days / 7)}w`;
	return new Date(iso).toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

/** Clean text from a feed for one line: no control characters, no line breaks. */
const oneLine = (text: string) => safe(text).replace(/\s+/g, ' ').trim();

const pad = (text: string, width: number) =>
	text + ' '.repeat(Math.max(0, width - visibleWidth(text)));

/** The line over the rows: the score headings over their bars. Empty when the bars don't fit. */
export function headingRow(theme: Theme, width: number) {
	if (width < SCORES_MIN_WIDTH) return '';
	const headings = SCORES.map(([, name]) => name.padEnd(BAR)).join(' ');
	const left = width - visibleWidth(headings) - AGE - 2;
	return theme.fg('ink-3', `${' '.repeat(left)}${headings}  ${' '.repeat(AGE)}`);
}

export interface RowOptions {
	index: number;
	selected: boolean;
	now?: number;
}

/** One item as one line of exactly `width` columns. */
export function itemRow(theme: Theme, item: StreamItem, width: number, opts: RowOptions) {
	const { index, selected } = opts;
	const marker = selected ? theme.fg('firefly-line', '▌') : ' ';
	const number = theme.fg('ink-3', String(index + 1).padStart(3));
	const unread = item.readAt ? ' ' : theme.fg('ink', '●');
	const star = item.starredAt ? theme.fg('lantern', '★') : ' ';
	const lead = `${marker}${number} ${unread}${star} `;

	const scores = width >= SCORES_MIN_WIDTH;
	const bars = scores
		? SCORES.map(([key, , fill]) => scoreBar(theme, item[key] as number | null, fill)).join(' ')
		: '';
	const when = theme.fg('ink-3', age(item.publishedAt, opts.now).padStart(AGE));
	const tail = `${bars ? `  ${bars}` : ''}  ${when} `;

	const room = width - visibleWidth(lead) - visibleWidth(tail);
	const sourceText = truncateToWidth(oneLine(item.sourceTitle), SOURCE_MAX, '…');
	// The source takes its room only once the title has a fair share.
	const showSource = room - visibleWidth(sourceText) - 2 >= 24;
	const titleRoom = showSource ? room - visibleWidth(sourceText) - 2 : room;
	const ink = item.readAt ? 'ink-2' : 'ink';
	// Search results bring their hits: those words in bold.
	const parts = (item as { titleParts?: { text: string; match: boolean }[] }).titleParts;
	const styled = parts?.length
		? parts
				.map((part) => {
					const text = safe(part.text).replace(/\s+/g, ' ');
					return part.match ? theme.paint(text, { fg: ink, bold: true }) : theme.fg(ink, text);
				})
				.join('')
				.trim()
		: theme.fg(ink, oneLine(item.title));
	const fitted = truncateToWidth(styled, Math.max(0, titleRoom), theme.fg(ink, '…'));
	const title = pad(fitted, Math.max(0, titleRoom));
	const source = showSource ? `  ${theme.fg('ink-3', sourceText)}` : '';

	const line = `${lead}${title}${source}${tail}`;
	return selected ? theme.raised('night-2', line) : line;
}
