/**
 * The reader (SI-560): one item in a reading column, as on the web. The meta line, the title, the
 * score bars and your labels, the link, the AI summary in a night-2 panel with its key points, then
 * the article in ink-prose at a 72-column measure, and the other sources that carry the story.
 */
import {
	hyperlink,
	Markdown,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
	type Component
} from '@earendil-works/pi-tui';
import { ITEM_LABELS, type ItemLabel, type ItemResponse, type StreamItem } from '@hotaru/sdk';
import { formatDate, safe } from '../format.ts';
import { htmlToMarkdown } from './html.ts';
import { age, scoreBar } from './rows.ts';
import type { Theme, Token } from './theme.ts';

/** The reading measure: prose caps at 72 characters, as on the web. */
export const MEASURE = 72;
const WORDS_PER_MINUTE = 230;

export const LABEL_NAMES: Record<ItemLabel, string> = {
	signal: 'Signal',
	facts: 'Facts',
	hype: 'Hype'
};
const LABEL_COLORS: Record<ItemLabel, Token> = {
	signal: 'firefly-line',
	facts: 'ink-2',
	hype: 'lantern'
};

export interface ReaderState {
	theme: Theme;
	/** The item as the stream had it; `detail` once the server sent all of it. */
	item: StreamItem | null;
	detail: ItemResponse | null;
	/** Why the detail didn't come. */
	error: string | null;
}

const oneLine = (text: string) => safe(text).replace(/\s+/g, ' ').trim();

/** Only http(s) links go to the terminal as links. */
// eslint-disable-next-line no-control-regex
const UNSAFE_IN_URL = /[\s\u0000-\u001f\u007f-\u009f]/;
export const linkable = (url: string | null): url is string =>
	!!url && /^https?:\/\//i.test(url) && !UNSAFE_IN_URL.test(url);

export class Reader implements Component {
	/** Its keys are its own: page keys scroll the article, not the screen. */
	readonly capturesViewportInput = true;
	onKey?: (data: string) => void;
	private readonly state: ReaderState;
	private article: { key: string; markdown: Markdown } | null = null;

	constructor(state: ReaderState) {
		this.state = state;
	}

	invalidate() {
		this.article = null;
	}

	handleInput(data: string) {
		this.onKey?.(data);
	}

	render(width: number) {
		const { theme, item, detail, error } = this.state;
		if (!item) return [];
		const measure = Math.max(20, Math.min(MEASURE, width - 4));
		const margin = ' '.repeat(Math.max(2, Math.floor((width - measure) / 2)));
		const lines: string[] = [''];
		const push = (...more: string[]) => lines.push(...more.map((l) => (l ? margin + l : '')));
		const wrap = (text: string, token: Token) => wrapTextWithAnsi(theme.fg(token, text), measure);

		push(theme.fg('ink-3', truncateToWidth(meta(item, detail), measure, '…')));
		push(...wrapTextWithAnsi(theme.paint(oneLine(item.title), { fg: 'ink', bold: true }), measure));
		push('');

		const bars = scoreLine(theme, item);
		if (bars) push(bars);
		push(labelLine(theme, item.labels));
		if (linkable(item.url)) {
			const shown = truncateToWidth(item.url, measure, '…');
			push(hyperlink(theme.fg('ink-3', shown), item.url));
		}
		push('');

		const summary = item.summary ? oneLine(item.summary) : null;
		if (summary) {
			const inner = measure - 4;
			const panel = [
				theme.fg('ink-3', 'Summary'),
				...wrapTextWithAnsi(theme.fg('ink-2', summary), inner),
				...(detail?.keyPoints ?? []).flatMap((point) =>
					wrapTextWithAnsi(theme.fg('ink-2', `• ${oneLine(point)}`), inner).map((l, i) =>
						i ? `  ${l}` : l
					)
				)
			];
			const edge = theme.fg('line-strong', '│');
			for (const line of ['', ...panel, '']) {
				const pad = ' '.repeat(Math.max(0, inner - visibleWidth(line)));
				push(`${edge}${theme.raised('night-2', ` ${line}${pad}  `)}`);
			}
			push('');
		}

		if (error) push(...wrap(error, 'ember-ink'));
		else if (!detail) push(theme.fg('ink-3', 'Loading the article…'));
		else if (detail.content) {
			push(...this.articleLines(detail, measure));
		} else {
			const why = detail.contentPrunedAt
				? 'The text was cleared after 90 days.'
				: 'The feed sent no text.';
			push(...wrap(`${why} o opens the original.`, 'ink-3'));
		}

		if (item.alsoCoveredBy.length) {
			push('', theme.fg('ink-3', 'Also covered by'));
			for (const other of item.alsoCoveredBy) {
				const line = `${oneLine(other.sourceTitle)} · ${oneLine(other.title)} · ${age(other.publishedAt)}`;
				push(theme.fg('ink-2', truncateToWidth(line, measure, '…')));
			}
		}
		push(
			'',
			theme.fg('ink-3', 'Esc back · n p next, previous · o original · s star · 1 2 3 labels'),
			''
		);
		return lines;
	}

	private articleLines(detail: ItemResponse, measure: number) {
		const { theme } = this.state;
		const key = `${detail.itemId}:${theme.scheme}:${theme.background}:${detail.contentExtractedAt ?? ''}`;
		if (this.article?.key !== key) {
			const markdown = new Markdown(htmlToMarkdown(detail.content ?? ''), 0, 0, theme.markdown, {
				color: (text) => theme.fg('ink-prose', text)
			});
			this.article = { key, markdown };
		}
		return this.article.markdown.render(measure);
	}
}

/** Source · author · when · reading time. */
function meta(item: StreamItem, detail: ItemResponse | null) {
	const words = detail?.wordCount ?? item.wordCount;
	const minutes = words ? Math.max(1, Math.round(words / WORDS_PER_MINUTE)) : null;
	return [
		oneLine(item.sourceTitle),
		item.author ? oneLine(item.author) : '',
		item.undated ? `Added ${formatDate(item.publishedAt)}` : formatDate(item.publishedAt),
		item.videoKind ? (item.videoKind === 'short' ? 'Short' : 'Video') : '',
		minutes ? `${minutes} min` : ''
	]
		.filter(Boolean)
		.join(' · ');
}

/** The three scores with their names, as under a card. Empty without scores. */
export function scoreLine(theme: Theme, item: StreamItem) {
	if (item.signal === null && item.facts === null && item.hype === null) return '';
	return ITEM_LABELS.map(
		(label) =>
			`${theme.fg('ink-3', LABEL_NAMES[label])} ${scoreBar(theme, item[label], LABEL_COLORS[label])}`
	).join('   ');
}

/** Your labels: what you say the item is. */
export function labelLine(theme: Theme, labels: readonly ItemLabel[]) {
	if (!labels.length) return theme.fg('ink-3', 'No labels yet · 1 2 3 set Signal, Facts, Hype');
	const named = labels
		.map((l) => theme.fg(LABEL_COLORS[l], LABEL_NAMES[l]))
		.join(theme.fg('ink-3', ' · '));
	return `${theme.fg('ink-3', 'Your labels ')}${named}`;
}
