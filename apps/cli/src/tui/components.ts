/**
 * The TUI's own components (SI-560). pi-tui gives the screen, the layout, the prompt and the
 * scrolling; these draw Hotaru: the dusk band, the stream, the status line and the panel that
 * overlays (help, and later the agent's requests) sit in.
 */
import {
	matchesKey,
	truncateToWidth,
	visibleWidth,
	type Component,
	type TuiMouseEvent,
	type TuiMouseEventResult
} from '@earendil-works/pi-tui';
import type { StreamItem } from '@hotaru/sdk';
import { headingRow, itemRow } from './rows.ts';
import type { Theme } from './theme.ts';

const pad = (text: string, width: number) =>
	text + ' '.repeat(Math.max(0, width - visibleWidth(text)));

/** `left` and `right` on one line of `width`, the left cut short when they don't both fit. */
export function spread(left: string, right: string, width: number) {
	const room = width - visibleWidth(right);
	if (room < 1) return truncateToWidth(right, width, '');
	const cut = visibleWidth(left) > room - 1 ? truncateToWidth(left, room - 1, '…') : left;
	return `${pad(cut, room)}${right}`;
}

/**
 * The dusk band: the mark and the server on the high blue, the view's title and the new-items
 * pill on the lower one. Fireflies (by day nothing: butterflies don't fit in a cell) sit still in
 * the band and nowhere else. With the transparent background, the band is the text alone over a
 * hairline.
 */
export interface HeaderState {
	theme: Theme;
	server: string;
	title: string;
	/** New items since the list was loaded: the view's one primary, a firefly pill. */
	newItems: number;
}

export class Header implements Component {
	private readonly state: HeaderState;

	constructor(state: HeaderState) {
		this.state = state;
	}

	invalidate() {}

	render(width: number) {
		const { theme, server, title, newItems } = this.state;
		const solid = theme.background === 'solid';
		const mark = `  ${theme.fg('ink', '蛍')} ${theme.fg('ink-2', 'Hotaru')}`;
		const right = `${theme.fg('ink-3', server)}  `;
		const gap = width - visibleWidth(mark) - visibleWidth(right);
		const top = gap < 1 ? spread(mark, right, width) : `${mark}${band(theme, gap, width)}${right}`;
		const pill = newItems
			? theme.paint(` ${newItems} new · r `, { fg: 'firefly-ink', bg: 'firefly' })
			: '';
		const second = spread(`  ${theme.fg('ink', title)}`, pill ? `${pill}  ` : '', width);
		if (!solid) return [top, second, theme.fg('line', '─'.repeat(width))];
		return [theme.band.high(top), theme.band.mid(second)];
	}
}

/**
 * The band's empty stretch between the mark and the server: blank, with a few still fireflies at
 * night in the solid background (by day the band stays empty: butterflies don't fit in a cell).
 */
function band(theme: Theme, gap: number, width: number) {
	if (theme.scheme !== 'night' || theme.background !== 'solid' || width < 60) {
		return ' '.repeat(gap);
	}
	const cells = Array.from({ length: gap }, () => ' ');
	for (const f of [0.31, 0.47, 0.58]) {
		const at = Math.floor(gap * f);
		if (at > 1 && at < gap - 2) cells[at] = theme.paint('·', { fg: 'firefly-line', dim: true });
	}
	return cells.join('');
}

export interface StreamState {
	theme: Theme;
	items: StreamItem[];
	selected: number;
	/** Shown instead of the rows: loading, empty, or an error. */
	message: { text: string; tone: 'quiet' | 'error' } | null;
}

/**
 * The stream: a heading over the score bars, then one row per item. It takes the keys while the
 * prompt doesn't; `onKey` decides what they do.
 */
export class StreamList implements Component {
	/** Page keys reach the list, not the screen's own scrolling, so the selection moves too. */
	readonly capturesViewportInput = true;
	onKey?: (data: string) => void;
	/** A click on a row; `clicks` is 2 for a double click. */
	onClickRow?: (index: number, clicks: number) => void;

	private readonly state: StreamState;

	constructor(state: StreamState) {
		this.state = state;
	}

	invalidate() {}

	/** The first item's line in the render: the heading takes one. */
	static readonly HEADER_LINES = 1;

	render(width: number) {
		const { theme, items, selected, message } = this.state;
		if (message || !items.length) {
			const text = message?.text ?? 'Nothing here.';
			const tone = message?.tone === 'error' ? 'ember-ink' : 'ink-3';
			return ['', `  ${theme.fg(tone, text)}`];
		}
		const heading = headingRow(theme, width);
		const now = Date.now();
		return [
			heading,
			...items.map((item, index) =>
				itemRow(theme, item, width, { index, selected: index === selected, now })
			)
		];
	}

	handleInput(data: string) {
		this.onKey?.(data);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== 'click' || event.button !== 'left') return undefined;
		const index = event.y - StreamList.HEADER_LINES;
		if (index < 0 || index >= this.state.items.length) return undefined;
		this.onClickRow?.(index, event.clickCount ?? 1);
		return { handled: true, focus: true };
	}
}

export interface Status {
	theme: Theme;
	server: string;
	connection: 'connecting' | 'live' | 'offline';
	unread: number;
	/** Changes the agent asked for that wait for you: lantern, they need a look. */
	approvals: number;
	/** A passing message: what a command did, or what went wrong. */
	note: { text: string; tone: 'quiet' | 'warn' | 'error' } | null;
	/** What the keys do where the focus is. */
	hint: string;
}

/**
 * The status line: the connection (healthy says nothing louder than ink-3; offline is lantern),
 * the last note, the unread count and a key hint.
 */
export class StatusLine implements Component {
	private readonly state: Status;

	constructor(state: Status) {
		this.state = state;
	}

	invalidate() {}

	render(width: number) {
		const { theme, connection, unread, approvals, note, hint } = this.state;
		const link =
			connection === 'offline'
				? theme.fg('lantern', 'offline, trying again')
				: theme.fg('ink-3', connection === 'live' ? 'live' : 'connecting…');
		const tone = note?.tone === 'error' ? 'ember-ink' : note?.tone === 'warn' ? 'lantern' : 'ink-2';
		const left = `  ${link}${note ? `  ${theme.fg(tone, note.text)}` : ''}`;
		const waiting = approvals
			? `${theme.fg('lantern', approvals === 1 ? '1 change waits' : `${approvals} changes wait`)}${theme.fg('ink-3', ' · ')}`
			: '';
		const right = `${waiting}${theme.fg('ink-3', `${unread} unread · ${hint}  `)}`;
		return [spread(left, right, width)];
	}
}

/**
 * A panel over the screen, as dialogs are on the web: night-2 inside a line-strong hairline. With
 * the transparent background the hairline alone sets it apart. Esc closes it.
 */
export class Panel implements Component {
	onClose?: () => void;
	readonly capturesViewportInput = true;

	private readonly theme: () => Theme;
	private readonly title: string;
	private readonly body: (width: number) => string[];

	constructor(theme: () => Theme, title: string, body: (width: number) => string[]) {
		this.theme = theme;
		this.title = title;
		this.body = body;
	}

	invalidate() {}

	render(width: number) {
		const theme = this.theme();
		const inner = Math.max(10, width - 4);
		const edge = (text: string) => theme.fg('line-strong', text);
		const fill = (text: string) => theme.raised('night-2', text);
		const heading = ` ${theme.paint(this.title, { fg: 'ink', bold: true })} `;
		const top =
			edge('╭─') + heading + edge('─'.repeat(Math.max(0, inner - visibleWidth(heading))) + '─╮');
		const rows = ['', ...this.body(inner), ''].map(
			(line) => edge('│') + fill(` ${pad(truncateToWidth(line, inner, '…'), inner)} `) + edge('│')
		);
		return [top, ...rows, edge(`╰${'─'.repeat(inner + 2)}╯`)];
	}

	handleInput(data: string) {
		if (matchesKey(data, 'escape') || matchesKey(data, 'enter') || data === 'q' || data === '?') {
			this.onClose?.();
		}
	}
}
