/**
 * Date formatting for the stream, the reader and the settings pages. A plain module: the dates
 * here are created and formatted on the spot, never kept as reactive state.
 *
 * Every function takes the user's DateSettings. The server and the browser get the same
 * settings from the (app) layout, so both write the same text and hydration matches.
 */
import type { DateFormat } from '@hotaru/core';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The choices on the Appearance page, in order. Same values as DATE_FORMATS in core. */
export const DATE_FORMAT_OPTIONS = [
	{ value: 'auto', label: 'Automatic', hint: 'Follows the language of your browser.' },
	{ value: 'eu', label: 'European', hint: 'Day first, 24-hour time.' },
	{ value: 'us', label: 'US', hint: 'Month first, 12-hour time.' },
	{ value: 'iso', label: 'ISO 8601', hint: 'Year first, 24-hour time.' }
] as const satisfies readonly { value: DateFormat; label: string; hint: string }[];

export interface DateSettings {
	format: DateFormat;
	/** The locale for auto, such as "de-DE". The fixed formats ignore it. */
	locale: string;
	/** The IANA time zone dates are shown in, such as "Europe/Berlin". */
	timeZone: string;
}

/** Now, as the API writes dates. */
export const nowIso = () => new Date().toISOString();

type Parts = {
	year: string;
	month: string;
	day: string;
	weekday: string;
	hour: string;
	minute: string;
	dayPeriod: string;
};

/**
 * The calendar fields of a date in the given time zone. The fixed formats are put together
 * from these by hand, so the text doesn't depend on the ICU version of Node or the browser.
 */
function parts(date: Date, timeZone: string, hour12: boolean): Parts {
	const out: Record<string, string> = {};
	const format = new Intl.DateTimeFormat('en-US', {
		timeZone,
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		weekday: 'long',
		hour: 'numeric',
		minute: '2-digit',
		hourCycle: hour12 ? 'h12' : 'h23'
	});
	for (const part of format.formatToParts(date)) out[part.type] = part.value;
	return out as Parts;
}

const pad = (value: string) => value.padStart(2, '0');

/** The date alone: "3.11.2025", "11/3/2025", "2025-11-03". Without the year: "3.11.", "11/3", "11-03". */
function fixedDate(p: Parts, format: Exclude<DateFormat, 'auto'>, withYear: boolean): string {
	if (format === 'eu') return withYear ? `${p.day}.${p.month}.${p.year}` : `${p.day}.${p.month}.`;
	if (format === 'us') return withYear ? `${p.month}/${p.day}/${p.year}` : `${p.month}/${p.day}`;
	const monthDay = `${pad(p.month)}-${pad(p.day)}`;
	return withYear ? `${p.year}-${monthDay}` : monthDay;
}

/** "14:05", or "2:05 PM" in the US format. */
function fixedTime(p: Parts, format: Exclude<DateFormat, 'auto'>): string {
	if (format === 'us') return `${p.hour}:${p.minute} ${p.dayPeriod}`;
	return `${pad(p.hour)}:${p.minute}`;
}

/** A date for a list: "Nov 3, 2025", "3.11.2025", "11/3/2025", "2025-11-03". */
export function shortDate(date: Date | string, settings: DateSettings, withYear = true): string {
	const then = new Date(date);
	const { format, locale, timeZone } = settings;
	if (format === 'auto') {
		return then.toLocaleDateString(locale, {
			timeZone,
			month: 'short',
			day: 'numeric',
			year: withYear ? 'numeric' : undefined
		});
	}
	return fixedDate(parts(then, timeZone, false), format, withYear);
}

/** A date and time for a table: "Nov 3, 2025, 2:05 PM", "3.11.2025, 14:05", "2025-11-03 14:05". */
export function dateTime(date: Date | string, settings: DateSettings): string {
	const then = new Date(date);
	const { format, locale, timeZone } = settings;
	if (format === 'auto') {
		return then.toLocaleString(locale, { timeZone, dateStyle: 'medium', timeStyle: 'short' });
	}
	const p = parts(then, timeZone, format === 'us');
	const separator = format === 'iso' ? ' ' : ', ';
	return `${fixedDate(p, format, true)}${separator}${fixedTime(p, format)}`;
}

/** The full date and time, for a tooltip: "Monday, 3.11.2025, 14:05". */
export function fullDate(date: Date | string, settings: DateSettings): string {
	const then = new Date(date);
	const { format, locale, timeZone } = settings;
	if (format === 'auto') {
		return then.toLocaleString(locale, { timeZone, dateStyle: 'full', timeStyle: 'short' });
	}
	return `${parts(then, timeZone, false).weekday}, ${dateTime(then, settings)}`;
}

/** The year of a date in the given time zone. */
const yearOf = (date: Date | number, timeZone: string) =>
	new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' }).format(date);

/**
 * "just now", "5 min ago", "3 h ago", "2 d ago", then a date in the chosen format. The year is
 * left out in the current year: "Nov 3" or "3.11.", and "Nov 3, 2025" or "3.11.2025" before.
 */
export function relativeTime(date: Date | string, now: number, settings: DateSettings): string {
	const then = new Date(date);
	const diff = now - then.getTime();
	if (diff < MINUTE) return 'just now';
	if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
	if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`;
	if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} d ago`;
	const sameYear = yearOf(then, settings.timeZone) === yearOf(now, settings.timeZone);
	return shortDate(then, settings, !sameYear);
}

/**
 * When an item was published, as a card or the reader shows it. An undated item says when
 * Hotaru found it instead, so a back catalog never claims to be "4 min ago".
 */
export function itemTime(
	item: { publishedAt: string; undated?: boolean },
	now: number,
	settings: DateSettings
) {
	const relative = relativeTime(item.publishedAt, now, settings);
	const full = fullDate(item.publishedAt, settings);
	if (!item.undated) return { text: relative, title: full };
	return { text: `Added ${relative}`, title: `The source gives no date. Added ${full}.` };
}

/**
 * The best locale from an Accept-Language header that this runtime can format, or "en".
 * The server uses it for the auto format, and the browser takes it over from the page data.
 */
export function localeFromHeader(header: string | null): string {
	const tags = (header ?? '')
		.split(',')
		.map((entry, index) => {
			const [tag, ...params] = entry.trim().split(';');
			const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
			return { tag: tag!.trim(), q: q ? Number(q.slice(2)) : 1, index };
		})
		.filter(({ tag, q }) => tag && tag !== '*' && q > 0 && !Number.isNaN(q))
		.sort((a, b) => b.q - a.q || a.index - b.index);
	for (const { tag } of tags) {
		try {
			const [supported] = Intl.DateTimeFormat.supportedLocalesOf(tag);
			if (supported) return supported;
		} catch {
			// A malformed tag: try the next one.
		}
	}
	return 'en';
}

/** The time zone if this runtime knows it, else null. */
export function validTimeZone(zone: string | null | undefined): string | null {
	if (!zone) return null;
	try {
		return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
	} catch {
		return null;
	}
}

/** 754 → "12:34", 3725 → "1:02:05". */
export function duration(seconds: number): string {
	const s = Math.round(seconds);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const rest = String(s % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

/** "5 min read" for an article of `wordCount` words, at 230 words a minute (SI-535). */
export function readingTime(wordCount: number | null | undefined): string | null {
	return wordCount ? `${Math.max(1, Math.round(wordCount / 230))} min read` : null;
}

/** A stream cursor for an item, as the API expects it: "<publishedAt ms>_<itemId>". */
export const cursorOf = (item: { publishedAt: string; itemId: string }) =>
	`${new Date(item.publishedAt).getTime()}_${item.itemId}`;
