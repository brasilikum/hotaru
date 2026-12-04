// YouTube subscriptions from Google Takeout (SI-526): YouTube and YouTube Music →
// subscriptions/subscriptions.csv, with the columns channel ID, channel URL and channel title.
// The header row is in the account's language ("Channel Id" or "Kanal-ID"), so columns are read
// by position.
import { OpmlError, type OpmlContents, type OpmlEntry, type OpmlInvalidEntry } from './opml.ts';

const CHANNEL_ID = /^UC[\w-]{22}$/;

/** A channel's free feed, the URL feed discovery also gives it. */
export const channelFeedUrl = (channelId: string) =>
	`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;

/** True when the text looks like a CSV file: not XML, and its first line has columns. */
export function looksLikeCsv(text: string): boolean {
	const start = text.replace(/^\uFEFF/, '').trimStart();
	return !start.startsWith('<') && /^[^\r\n]*,/.test(start);
}

/**
 * Reads the channels of a Takeout subscriptions.csv as import entries. Throws OpmlError when no
 * row names a YouTube channel.
 */
export function readTakeoutCsv(text: string): OpmlContents {
	const rows = parseCsv(text.replace(/^\uFEFF/, ''));
	const byId = new Map<string, OpmlEntry>();
	const invalid: OpmlInvalidEntry[] = [];
	let repeated = 0;

	rows.forEach((row, index) => {
		const [id = '', url = '', title = ''] = row.map((cell) => cell.trim());
		if (!id && !url && !title) return;
		if (!CHANNEL_ID.test(id)) {
			// The first row is the header, in whatever language the account uses.
			if (index > 0)
				invalid.push({ title: title || undefined, url: url || undefined, reason: 'No channel ID' });
			return;
		}
		if (byId.has(id)) {
			repeated++;
			return;
		}
		byId.set(id, {
			type: 'youtube',
			url: channelFeedUrl(id),
			title: title || undefined,
			siteUrl: url || `https://www.youtube.com/channel/${id}`,
			tags: []
		});
	});

	if (!byId.size) {
		throw new OpmlError(
			'That file has no YouTube channels. Use subscriptions.csv from Google Takeout, or an OPML file.'
		);
	}
	return { entries: [...byId.values()], invalid, repeated };
}

/** RFC 4180 CSV: quoted fields with commas, quotes ("") and line breaks; CRLF or LF. */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i]!;
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') {
				field += '"';
				i++;
			} else if (c === '"') {
				quoted = false;
			} else {
				field += c;
			}
		} else if (c === '"' && field === '') {
			quoted = true;
		} else if (c === ',') {
			row.push(field);
			field = '';
		} else if (c === '\n' || c === '\r') {
			if (c === '\r' && text[i + 1] === '\n') i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = '';
		} else {
			field += c;
		}
	}
	if (field !== '' || row.length) {
		row.push(field);
		rows.push(row);
	}
	return rows;
}
