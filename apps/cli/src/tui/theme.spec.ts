import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
	BAND,
	createTheme,
	designName,
	isLight,
	PALETTES,
	pickScheme,
	resolveColor,
	SCHEMES,
	TOKENS
} from './theme.ts';

/** The color tokens in DESIGN.md's frontmatter: `  name: 'value'`. */
async function designColors() {
	const text = await readFile(new URL('../../../web/DESIGN.md', import.meta.url), 'utf8');
	const front = text.split(/^---$/m)[1]!;
	const colors = new Map<string, string>();
	for (const [, name, value] of front.matchAll(/^ {2}([\w-]+): '([^']+)'$/gm)) {
		colors.set(name!, value!);
	}
	return colors;
}

describe('the theme (SI-560)', () => {
	it('uses the colors DESIGN.md sets, night and day', async () => {
		const colors = await designColors();
		for (const scheme of SCHEMES) {
			for (const token of TOKENS) {
				expect([designName(scheme, token), PALETTES[scheme][token]]).toEqual([
					designName(scheme, token),
					colors.get(designName(scheme, token))
				]);
			}
		}
		expect(BAND.night).toEqual({
			high: colors.get('dusk-high'),
			mid: colors.get('dusk-mid'),
			creature: colors.get('firefly-glow')
		});
		expect(BAND.day).toEqual({
			high: colors.get('day-dusk-high'),
			mid: colors.get('day-dusk-mid'),
			creature: colors.get('day-creature-ink')
		});
	});

	it('mixes translucent tokens over the ground', () => {
		const night1 = resolveColor('#0b1020', { r: 0, g: 0, b: 0 });
		expect(night1).toEqual({ r: 11, g: 16, b: 32 });
		// The hairline: 11 % of rgb(170 185 230) over night-1.
		expect(resolveColor('rgb(170 185 230 / 0.11)', night1)).toEqual({ r: 28, g: 35, b: 54 });
		expect(() => resolveColor('blue', night1)).toThrow();
	});

	it('picks night or day', () => {
		expect(isLight({ r: 241, g: 244, b: 249 })).toBe(true);
		expect(isLight({ r: 11, g: 16, b: 32 })).toBe(false);
		expect(pickScheme('day', { r: 0, g: 0, b: 0 }, {})).toBe('day');
		expect(pickScheme('auto', { r: 255, g: 255, b: 255 }, {})).toBe('day');
		expect(pickScheme('auto', { r: 30, g: 30, b: 30 }, {})).toBe('night');
		expect(pickScheme('auto', undefined, { COLORFGBG: '0;15' })).toBe('day');
		expect(pickScheme('auto', undefined, { COLORFGBG: '15;0' })).toBe('night');
		expect(pickScheme('auto', undefined, {})).toBe('night');
	});

	it('paints the ground only with the solid background, and gives it back', () => {
		const solid = createTheme({ scheme: 'night', background: 'solid', mode: 'truecolor' });
		expect(solid.enter).toBe('\x1b]10;#e8eaf1\x07\x1b]11;#0b1020\x07');
		expect(solid.leave).toBe('\x1b]110\x07\x1b]111\x07');
		expect(solid.raised('night-2', 'x')).toContain('\x1b[48;2;16;23;44m');

		const clear = createTheme({ scheme: 'night', background: 'transparent', mode: 'truecolor' });
		expect([clear.enter, clear.leave, clear.raised('night-2', 'x')]).toEqual(['', '', 'x']);
	});

	it('mixes hairlines over the terminal’s own background when it is transparent', () => {
		const theme = createTheme({
			scheme: 'day',
			background: 'transparent',
			mode: 'truecolor',
			terminalBackground: { r: 255, g: 255, b: 255 }
		});
		// 10 % of rgb(30 45 95) over white.
		expect(theme.colors.line).toEqual({ r: 233, g: 234, b: 239 });
	});

	it('falls back to 256 colors', () => {
		const theme = createTheme({ scheme: 'night', background: 'solid', mode: '256color' });
		// eslint-disable-next-line no-control-regex
		expect(theme.fg('firefly-line', 'x')).toMatch(/^\x1b\[38;5;\d+mx\x1b\[39m$/);
	});
});
