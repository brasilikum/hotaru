/** Plain-text output for people (SI-559). No colours: it stays readable in logs and pipes. */
import type { SearchResult, StreamItem } from '@hotaru/sdk';

const dateTime = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' });

/** 2026-11-19 14:02, in your time zone. */
export const formatDate = (iso: string | Date) => dateTime.format(new Date(iso));

/**
 * One line per item: its ID (for `star` and `label`), when, unread ● and starred ★, the source
 * and the title.
 */
export function itemLine(item: StreamItem) {
	const flags = `${item.readAt ? ' ' : '●'}${item.starredAt ? '★' : ' '}`;
	return `${item.itemId}  ${formatDate(item.publishedAt)}  ${flags}  ${item.sourceTitle} · ${item.title}`;
}

/** The item line, its link and its summary (or excerpt), indented. */
export function itemBlock(item: StreamItem) {
	const lines = [itemLine(item)];
	if (item.url) lines.push(`    ${item.url}`);
	const text = item.summary ?? item.excerpt;
	if (text) lines.push(...wrap(text, 92).map((line) => `    ${line}`));
	return lines.join('\n');
}

/** A search hit: the item line and the words around the hits, the hits in «». */
export function searchBlock(result: SearchResult) {
	const snippet = result.snippet
		.map((part) => (part.match ? `«${part.text}»` : part.text))
		.join('');
	return snippet.trim() ? `${itemLine(result)}\n    ${snippet.trim()}` : itemLine(result);
}

export function wrap(text: string, width: number) {
	const lines: string[] = [];
	let line = '';
	for (const word of text.split(/\s+/).filter(Boolean)) {
		if (line && line.length + word.length + 1 > width) {
			lines.push(line);
			line = word;
		} else line = line ? `${line} ${word}` : word;
	}
	if (line) lines.push(line);
	return lines;
}

/** Rows of label/value pairs, the labels padded to one width. */
export function table(rows: [string, string][]) {
	const width = Math.max(...rows.map(([label]) => label.length));
	return rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join('\n');
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Removes control characters other than newline and tab from text bound for the terminal. Titles,
 * summaries and messages come from feeds and the server, and an escape sequence in them could
 * rewrite the screen or the terminal title. JSON output needs no such care: JSON escapes them.
 */
export function safe(text: string): string {
	// eslint-disable-next-line no-control-regex
	return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}
