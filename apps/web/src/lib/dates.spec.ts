import { describe, expect, it } from 'vitest';
import {
	dateTime,
	fullDate,
	itemTime,
	localeFromHeader,
	readingTime,
	relativeTime,
	shortDate,
	validTimeZone,
	type DateSettings
} from './dates.ts';

const DAY = 24 * 60 * 60_000;
const zone = 'Europe/Berlin';
const settings = (format: DateSettings['format'], locale = 'en-US'): DateSettings => ({
	format,
	locale,
	timeZone: zone
});

// Tuesday 3 November 2026, 14:05 in Berlin (UTC+1), and a date in the year before.
const sameYear = new Date('2026-11-03T13:05:00Z');
const lastYear = new Date('2025-02-07T08:09:00Z');
const now = new Date('2026-11-20T12:00:00Z').getTime();

describe('relativeTime', () => {
	it('stays relative for a week', () => {
		const s = settings('eu');
		expect(relativeTime(new Date(now - 30_000), now, s)).toBe('just now');
		expect(relativeTime(new Date(now - 5 * 60_000), now, s)).toBe('5 min ago');
		expect(relativeTime(new Date(now - 3 * 60 * 60_000), now, s)).toBe('3 h ago');
		expect(relativeTime(new Date(now - 2 * DAY), now, s)).toBe('2 d ago');
	});

	it.each([
		['eu', '3.11.', '7.2.2025'],
		['us', '11/3', '2/7/2025'],
		['iso', '11-03', '2025-02-07'],
		['auto', 'Nov 3', 'Feb 7, 2025']
	] as const)('writes older dates in the %s format', (format, thisYear, before) => {
		expect(relativeTime(sameYear, now, settings(format))).toBe(thisYear);
		expect(relativeTime(lastYear, now, settings(format))).toBe(before);
	});

	it('follows the locale in the auto format', () => {
		expect(relativeTime(sameYear, now, settings('auto', 'de-DE'))).toBe('3. Nov.');
	});

	it('takes the year in the given time zone', () => {
		// 31 December 23:30 UTC is already the new year in Berlin.
		const newYear = new Date('2025-12-31T23:30:00Z');
		expect(relativeTime(newYear, now, settings('iso'))).toBe('01-01');
		expect(relativeTime(newYear, now, { ...settings('iso'), timeZone: 'UTC' })).toBe('2025-12-31');
	});
});

describe('dates with time', () => {
	it.each([
		['eu', '3.11.2026, 14:05', 'Tuesday, 3.11.2026, 14:05'],
		['us', '11/3/2026, 2:05 PM', 'Tuesday, 11/3/2026, 2:05 PM'],
		['iso', '2026-11-03 14:05', 'Tuesday, 2026-11-03 14:05']
	] as const)('writes the %s format', (format, table, tooltip) => {
		expect(dateTime(sameYear, settings(format))).toBe(table);
		expect(fullDate(sameYear, settings(format))).toBe(tooltip);
	});

	it('pads the hour in 24-hour time and writes midnight as 12 AM in the US', () => {
		const midnight = new Date('2026-12-30T23:07:00Z');
		expect(dateTime(midnight, settings('eu'))).toBe('31.12.2026, 00:07');
		expect(dateTime(midnight, settings('us'))).toBe('12/31/2026, 12:07 AM');
	});

	it('uses the locale in the auto format', () => {
		expect(fullDate(sameYear, settings('auto', 'en-US'))).toMatch(
			/^Tuesday, November 3, 2026 at 2:05\sPM$/
		);
		expect(fullDate(sameYear, settings('auto', 'de-DE'))).toBe(
			'Dienstag, 3. November 2026 um 14:05'
		);
	});

	it('writes a date without the year on request', () => {
		expect(shortDate(sameYear, settings('eu'))).toBe('3.11.2026');
		expect(shortDate(sameYear, settings('eu'), false)).toBe('3.11.');
	});
});

describe('itemTime', () => {
	it('gives the relative time and the full date as the title', () => {
		expect(itemTime({ publishedAt: sameYear.toISOString() }, now, settings('eu'))).toEqual({
			text: '3.11.',
			title: 'Tuesday, 3.11.2026, 14:05'
		});
	});

	it('says when an undated item was added', () => {
		const time = itemTime(
			{ publishedAt: sameYear.toISOString(), undated: true },
			now,
			settings('iso')
		);
		expect(time.text).toBe('Added 11-03');
		expect(time.title).toBe('The source gives no date. Added Tuesday, 2026-11-03 14:05.');
	});
});

describe('localeFromHeader', () => {
	it('takes the preferred language', () => {
		expect(localeFromHeader('de-DE,de;q=0.9,en;q=0.8')).toBe('de-DE');
		expect(localeFromHeader('en;q=0.5, fr-CH')).toBe('fr-CH');
	});

	it('falls back to English', () => {
		expect(localeFromHeader(null)).toBe('en');
		expect(localeFromHeader('*')).toBe('en');
		expect(localeFromHeader('not a locale!!')).toBe('en');
	});
});

describe('validTimeZone', () => {
	it('accepts known zones only', () => {
		expect(validTimeZone('Europe/Berlin')).toBe('Europe/Berlin');
		expect(validTimeZone('Mars/Olympus')).toBeNull();
		expect(validTimeZone(undefined)).toBeNull();
	});
});

describe('readingTime', () => {
	it('is at least a minute, at 230 words a minute, and nothing without a count', () => {
		expect(readingTime(50)).toBe('1 min read');
		expect(readingTime(1150)).toBe('5 min read');
		expect(readingTime(0)).toBeNull();
		expect(readingTime(null)).toBeNull();
	});
});
