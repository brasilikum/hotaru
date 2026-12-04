/**
 * The agent chat in the TUI (SI-560): the same durable conversation as the web app's panel
 * (chat.md). The transcript in a reading column, the answer as it's written, and the changes the
 * agent asks for in a panel over the screen, where you confirm or cancel them.
 */
import {
	matchesKey,
	Markdown,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
	type Component
} from '@earendil-works/pi-tui';
import type { ChatMessage, ChatResponse, StreamItem } from '@hotaru/sdk';
import { safe } from '../format.ts';
import { MEASURE } from './reader.ts';
import type { Theme } from './theme.ts';

/** Items that go with the next message, as on the web (SI-550). */
export const MAX_QUOTES = 5;

/** A tool's name for people: `update_keyword` → "Update keyword". */
export const toolLabel = (tool: string) => {
	const words = tool.replace(/[_-]+/g, ' ').trim();
	return words ? words[0]!.toUpperCase() + words.slice(1) : 'Tool';
};

const oneLine = (text: string) => safe(text).replace(/\s+/g, ' ').trim();

export interface ChatState {
	theme: Theme;
	chat: ChatResponse | null;
	/** Why the chat couldn't be loaded. */
	error: string | null;
}

/**
 * The transcript: your messages under a "You" caption with the items you sent along, the agent's
 * answers set as Markdown in ink-prose, a quiet line per tool call, your decisions, and the answer
 * being written. A failed answer says why, in ember.
 */
export class ChatView implements Component {
	readonly capturesViewportInput = true;
	onKey?: (data: string) => void;
	private readonly state: ChatState;
	private readonly cache = new Map<string, Markdown>();

	constructor(state: ChatState) {
		this.state = state;
	}

	invalidate() {
		this.cache.clear();
	}

	handleInput(data: string) {
		this.onKey?.(data);
	}

	private markdown(key: string, text: string) {
		const { theme } = this.state;
		const id = `${key}:${theme.scheme}:${theme.background}`;
		let md = this.cache.get(id);
		if (!md) {
			md = new Markdown(safe(text), 0, 0, theme.markdown, {
				color: (t) => theme.fg('ink-prose', t)
			});
			if (this.cache.size > 400) this.cache.clear();
			this.cache.set(id, md);
		}
		return md;
	}

	render(width: number) {
		const { theme, chat, error } = this.state;
		const measure = Math.max(20, Math.min(MEASURE, width - 4));
		const margin = ' '.repeat(Math.max(2, Math.floor((width - measure) / 2)));
		const lines: string[] = [''];
		const push = (...more: string[]) => lines.push(...more.map((l) => (l ? margin + l : '')));
		const wrap = (text: string, token: Parameters<Theme['fg']>[0]) =>
			wrapTextWithAnsi(theme.fg(token, text), measure);

		if (error) {
			push(...wrap(error, 'ember-ink'));
			return lines;
		}
		if (!chat) {
			push(theme.fg('ink-3', 'Loading the chat…'));
			return lines;
		}
		if (!chat.messages.length && !chat.busy) {
			push(
				...wrap(
					'Ask the agent about your stream, or ask it to change keywords, sources and filters.',
					'ink-2'
				),
				'',
				...wrap('Type a message below. c on an item sends it along.', 'ink-3')
			);
			return lines;
		}
		let previous: ChatMessage['role'] | null = null;
		for (const message of chat.messages) {
			const gap = previous && !(previous === 'tool' && message.role === 'tool');
			if (gap) push('');
			push(...this.message(message, measure));
			previous = message.role;
		}
		if (chat.busy) {
			push('', theme.fg('ink-3', 'Agent'));
			if (chat.pending) push(...this.markdown('pending', chat.pending).render(measure));
			push(theme.fg('ink-3', 'Writing…'));
		} else if (chat.failure) {
			push('', ...wrap(`No answer: ${oneLine(chat.failure)}`, 'ember-ink'));
		}
		if (chat.actions.length) {
			push(
				'',
				...wrap(
					`${chat.actions.length === 1 ? 'A change waits' : `${chat.actions.length} changes wait`} for you: /changes`,
					'lantern'
				)
			);
		}
		push('');
		return lines;
	}

	private message(message: ChatMessage, measure: number): string[] {
		const { theme } = this.state;
		switch (message.role) {
			case 'user': {
				const quotes = (message.quotes ?? []).map((q) =>
					theme.fg(
						'ink-3',
						truncateToWidth(`↳ ${oneLine(q.title)} · ${oneLine(q.source)}`, measure, '…')
					)
				);
				// The server writes the quote lines into the text; the quotes show them already.
				const text = message.quotes?.length
					? message.text
							.split('\n')
							.filter((line) => !/^> Item \S+:/.test(line))
							.join('\n')
							.trim()
					: message.text;
				return [
					theme.fg('ink-3', 'You'),
					...quotes,
					...wrapTextWithAnsi(theme.fg('ink', safe(text)), measure)
				];
			}
			case 'assistant':
				return [
					theme.fg('ink-3', 'Agent'),
					...this.markdown(`m${message.id}`, message.text).render(measure),
					...(message.view
						? [theme.fg('ink-3', 'Showed a view: open the chat in the web app to see it.')]
						: [])
				];
			case 'tool': {
				const label = `· ${toolLabel(message.tool ?? '')}`;
				return [
					message.isError
						? theme.fg(
								'ember-ink',
								truncateToWidth(`${label}: ${oneLine(message.text)}`, measure, '…')
							)
						: theme.fg('ink-3', label)
				];
			}
			case 'event':
				return wrapTextWithAnsi(
					theme.paint(safe(message.text), { fg: 'ink-3', italic: true }),
					measure
				);
		}
	}
}

/** The items going with the next message, over the prompt. Empty when there are none. */
export class QuoteLine implements Component {
	private readonly state: { theme: Theme; quotes: StreamItem[] };

	constructor(state: { theme: Theme; quotes: StreamItem[] }) {
		this.state = state;
	}

	invalidate() {}

	render(width: number) {
		const { theme, quotes } = this.state;
		if (!quotes.length) return [];
		const each = Math.max(12, Math.floor((width - 12) / quotes.length) - 3);
		const chips = quotes
			.map((item) => theme.fg('ink-2', `“${truncateToWidth(oneLine(item.title), each, '…')}”`))
			.join(theme.fg('ink-3', ' · '));
		const line = `  ${theme.fg('ink-3', 'With')} ${chips}`;
		const hint = theme.fg('ink-3', '  c again takes one back');
		return [
			visibleWidth(line) + visibleWidth(hint) <= width
				? line + hint
				: truncateToWidth(line, width, '…')
		];
	}
}

export interface Approval {
	id: string;
	tool: string;
	summary: string;
}

/**
 * The changes the agent asks for, in a panel over the screen. One at a time is chosen (j/k); y or
 * Enter confirms it (the panel's one primary, in firefly), n or x cancels it, Esc leaves them
 * waiting.
 */
export class ApprovalPanel implements Component {
	readonly capturesViewportInput = true;
	selected = 0;
	busy = false;
	onDecide?: (approval: Approval, action: 'confirm' | 'cancel') => void;
	onClose?: () => void;
	private readonly theme: () => Theme;
	private readonly approvals: () => Approval[];

	constructor(theme: () => Theme, approvals: () => Approval[]) {
		this.theme = theme;
		this.approvals = approvals;
	}

	invalidate() {}

	render(width: number) {
		const theme = this.theme();
		const approvals = this.approvals();
		this.selected = Math.min(this.selected, Math.max(0, approvals.length - 1));
		const inner = Math.max(20, width - 4);
		const edge = (text: string) => theme.fg('line-strong', text);
		const fill = (text: string) => theme.raised('night-2', text);
		const title = ` ${theme.paint(approvals.length === 1 ? 'The agent asks to' : `The agent asks for ${approvals.length} changes`, { fg: 'ink', bold: true })} `;
		const top =
			edge('╭─') + title + edge('─'.repeat(Math.max(0, inner - visibleWidth(title))) + '─╮');
		const body: string[] = [''];
		approvals.forEach((approval, index) => {
			const chosen = index === this.selected;
			const mark = chosen ? theme.fg('firefly-line', '▌') : ' ';
			const text = wrapTextWithAnsi(
				theme.fg(chosen ? 'ink' : 'ink-2', oneLine(approval.summary)),
				inner - 2
			);
			text.forEach((line, i) => body.push(`${i ? ' ' : mark} ${line}`));
			body.push(` ${theme.fg('ink-3', `  ${toolLabel(approval.tool)}`)}`);
			body.push('');
		});
		const confirm = theme.paint(' y Confirm ', { fg: 'firefly-ink', bg: 'firefly' });
		const cancel = theme.fg('ink-2', ' n Cancel ');
		body.push(
			this.busy
				? theme.fg('ink-3', 'Sending…')
				: `${confirm} ${cancel} ${theme.fg('ink-3', approvals.length > 1 ? '  j k choose · Esc later' : '  Esc later')}`
		);
		body.push('');
		const rows = body.map((line) => {
			const fitted = truncateToWidth(line, inner, '…');
			const pad = ' '.repeat(Math.max(0, inner - visibleWidth(fitted)));
			return edge('│') + fill(` ${fitted}${pad} `) + edge('│');
		});
		return [top, ...rows, edge(`╰${'─'.repeat(inner + 2)}╯`)];
	}

	handleInput(data: string) {
		const approvals = this.approvals();
		const chosen = approvals[this.selected];
		if (data === 'j' || matchesKey(data, 'down')) {
			this.selected = Math.min(approvals.length - 1, this.selected + 1);
		} else if (data === 'k' || matchesKey(data, 'up')) {
			this.selected = Math.max(0, this.selected - 1);
		} else if (matchesKey(data, 'escape') || data === 'q') {
			this.onClose?.();
		} else if (chosen && !this.busy && (data === 'y' || matchesKey(data, 'enter'))) {
			this.onDecide?.(chosen, 'confirm');
		} else if (chosen && !this.busy && (data === 'n' || data === 'x')) {
			this.onDecide?.(chosen, 'cancel');
		}
	}
}
