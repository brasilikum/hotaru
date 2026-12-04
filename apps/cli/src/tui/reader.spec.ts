import { stripTerminalSequences } from '@earendil-works/pi-tui';
import { itemResponse, streamItem } from '@hotaru/sdk';
import { describe, expect, it } from 'vitest';
import { item as fixture, itemDetail } from '../fixtures.ts';
import { labelLine, linkable, MEASURE, Reader, scoreLine } from './reader.ts';
import { createTheme } from './theme.ts';

const theme = createTheme({ scheme: 'night', background: 'transparent', mode: 'truecolor' });
const item = streamItem.parse({
	...fixture,
	summary: 'Fireflies glow to find each other.',
	signal: 0.8,
	facts: 0.5,
	hype: 0.1
});
const plain = (lines: string[]) => lines.map((l) => stripTerminalSequences(l).trimEnd());

describe('the reader (SI-560)', () => {
	it('shows the item while its detail loads', () => {
		const lines = plain(new Reader({ theme, item, detail: null, error: null }).render(100));
		expect(lines.join('\n')).toContain('Fireflies at dusk');
		expect(lines.join('\n')).toContain('Summary');
		expect(lines.join('\n')).toContain('Fireflies glow to find each other.');
		expect(lines.join('\n')).toContain('Loading the article…');
	});

	it('sets the article in a centered column of at most 72 characters', () => {
		const detail = itemResponse.parse({
			...itemDetail,
			...item,
			content: `<p>${'word '.repeat(80)}</p><ul><li>One point</li></ul>`,
			keyPoints: ['They flash in patterns.']
		});
		const lines = plain(new Reader({ theme, item, detail, error: null }).render(120));
		const text = lines.join('\n');
		expect(text).toContain('• They flash in patterns.');
		expect(text).toMatch(/^ +- One point$/m);
		const margin = Math.floor((120 - MEASURE) / 2);
		const article = lines.filter((l) => l.includes('word word'));
		expect(article.length).toBeGreaterThan(1);
		for (const line of article) {
			expect(line.startsWith(' '.repeat(margin) + 'word')).toBe(true);
			expect(line.length - margin).toBeLessThanOrEqual(MEASURE);
		}
	});

	it('says when there is no text, and why the detail failed', () => {
		const detail = itemResponse.parse({ ...itemDetail, ...item, content: null });
		expect(plain(new Reader({ theme, item, detail, error: null }).render(80)).join('\n')).toContain(
			'The feed sent no text. o opens the original.'
		);
		expect(
			plain(new Reader({ theme, item, detail: null, error: 'Not found.' }).render(80)).join('\n')
		).toContain('Not found.');
	});

	it('names the scores and your labels', () => {
		expect(stripTerminalSequences(scoreLine(theme, item))).toBe(
			'Signal ━━━━━━   Facts ━━━━━━   Hype ━━━━━━'
		);
		expect(scoreLine(theme, { ...item, signal: null, facts: null, hype: null })).toBe('');
		expect(stripTerminalSequences(labelLine(theme, ['signal', 'hype']))).toBe(
			'Your labels Signal · Hype'
		);
		expect(stripTerminalSequences(labelLine(theme, []))).toContain('No labels yet');
	});

	it('links only http addresses without control characters', () => {
		expect(linkable('https://a.test/x')).toBe(true);
		expect(linkable('javascript:alert(1)')).toBe(false);
		expect(linkable('https://a.test/\u001b]8;;x')).toBe(false);
		expect(linkable(null)).toBe(false);
	});
});
