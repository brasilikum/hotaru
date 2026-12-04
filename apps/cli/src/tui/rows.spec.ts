import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamItem } from '@hotaru/sdk';
import { item as fixture } from '../fixtures.ts';
import { age, headingRow, itemRow, scoreBar, SCORES_MIN_WIDTH } from './rows.ts';
import { createTheme } from './theme.ts';

const item = streamItem.parse(fixture);
const theme = createTheme({ scheme: 'night', background: 'solid', mode: 'truecolor' });
const plain = (text: string) => stripTerminalSequences(text);
const now = Date.parse('2026-11-21T12:00:00Z');

describe('stream rows (SI-560)', () => {
	it('fills the width exactly, wide or narrow', () => {
		for (const width of [40, 72, SCORES_MIN_WIDTH, 120, 200]) {
			const row = itemRow(theme, item, width, { index: 0, selected: false, now });
			expect(visibleWidth(row)).toBe(width);
		}
	});

	it('shows the number, the state, the title, the source and the age', () => {
		const row = plain(
			itemRow(
				theme,
				{
					...item,
					signal: 0.8,
					facts: 0.5,
					hype: 0.1,
					readAt: null,
					starredAt: '2026-11-21T11:00:00Z',
					publishedAt: '2026-11-21T09:00:00Z'
				},
				120,
				{ index: 2, selected: false, now }
			)
		);
		expect(row).toMatch(/^ {3}3 ●★ Fireflies at dusk +Night Notes {2}━{6} ━{6} ━{6} +3h $/);
	});

	it('marks the selected row with the firefly line', () => {
		const row = itemRow(theme, item, 100, { index: 0, selected: true, now });
		expect(plain(row).startsWith('▌')).toBe(true);
		expect(row).toContain('\x1b[38;2;216;242;106m▌');
	});

	it('leaves the score bars out on narrow terminals', () => {
		const row = plain(
			itemRow(theme, { ...item, signal: 0.9 }, SCORES_MIN_WIDTH - 1, {
				index: 0,
				selected: false,
				now
			})
		);
		expect(row).not.toContain('━');
		expect(headingRow(theme, SCORES_MIN_WIDTH - 1)).toBe('');
		expect(plain(headingRow(theme, 120))).toMatch(/Signal Facts {2}Hype {4}/);
	});

	it('cleans control characters out of feed titles', () => {
		const row = itemRow(theme, { ...item, title: 'Evil\x1b]0;pwned\x07 title\nnext' }, 100, {
			index: 0,
			selected: false,
			now
		});
		expect(plain(row)).toContain('Evil]0;pwned title next');
	});

	it('draws a score as cells of the bar', () => {
		expect(plain(scoreBar(theme, 0.5, 'firefly-line'))).toBe('━━━━━━');
		expect(scoreBar(theme, 0.5, 'firefly-line').match(/216;242;106m(━+)/)?.[1]).toBe('━━━');
		expect(scoreBar(theme, null, 'ink-2')).toBe('      ');
	});

	it('says how long ago in a few characters', () => {
		const ago = (ms: number) => age(new Date(now - ms).toISOString(), now);
		expect(ago(10_000)).toBe('now');
		expect(ago(5 * 60_000)).toBe('5m');
		expect(ago(3 * 3_600_000)).toBe('3h');
		expect(ago(2 * 86_400_000)).toBe('2d');
		expect(ago(21 * 86_400_000)).toBe('3w');
		expect(age('2026-01-05T12:00:00Z', now)).toBe('Jan 5');
	});

	describe('in a far time zone', () => {
		afterEach(() => vi.unstubAllEnvs());

		it('dates an older item by the day where the reader is, not in UTC', () => {
			vi.stubEnv('TZ', 'Pacific/Kiritimati'); // UTC+14
			expect(age('2026-01-05T12:00:00Z', now)).toBe('Jan 6');
			expect(age(new Date(now - 2 * 86_400_000).toISOString(), now)).toBe('2d');
			vi.stubEnv('TZ', 'Pacific/Pago_Pago'); // UTC-11
			expect(age('2026-01-05T08:00:00Z', now)).toBe('Jan 4');
			expect(age(new Date(now - 2 * 86_400_000).toISOString(), now)).toBe('2d');
		});
	});

	it('sets search hits in bold', () => {
		const hit = {
			...item,
			titleParts: [
				{ text: 'Fireflies', match: true },
				{ text: ' at dusk', match: false }
			]
		};
		const row = itemRow(theme, hit, 100, { index: 0, selected: false, now });
		expect(row).toContain('\x1b[1mFireflies\x1b[22m');
		expect(plain(row)).toContain('Fireflies at dusk');
	});
});
