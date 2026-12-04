/**
 * The design system in the terminal (SI-560). The colors are the web app's tokens from
 * apps/web/DESIGN.md, night and day; theme.spec.ts fails when they drift apart. A terminal has no
 * fonts and no shadows, so the named rules carry the rest: one firefly light (Signal, the selected
 * row, the caret, the one primary pill), three inks for text, lantern for "needs a look", ember for
 * failures, and nothing at all for healthy states.
 *
 * Two backgrounds: `solid` paints the terminal's own ground in night-1 (or the day's pale indigo)
 * with OSC 11 and gives it back on exit; `transparent` keeps the terminal's background and colors
 * only the text. Translucent tokens (hairlines) are mixed over whatever ground is in use.
 */
import {
	rgbColor,
	styleText,
	type EditorTheme,
	type MarkdownTheme,
	type SelectListTheme,
	type TerminalColorMode,
	type TextAttributes
} from '@earendil-works/pi-tui';

export const SCHEMES = ['night', 'day'] as const;
export type Scheme = (typeof SCHEMES)[number];
/** `auto` follows the terminal: day on a light background, night otherwise. */
export const THEME_CHOICES = ['auto', ...SCHEMES] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];
export const BACKGROUNDS = ['solid', 'transparent'] as const;
export type Background = (typeof BACKGROUNDS)[number];

/** The tokens the terminal uses, named as in DESIGN.md (the day ones there carry a `day-` prefix). */
export const TOKENS = [
	'night-0',
	'night-1',
	'night-2',
	'night-3',
	'night-4',
	'ink',
	'ink-2',
	'ink-3',
	'ink-prose',
	'line',
	'line-strong',
	'firefly',
	'firefly-ink',
	'firefly-line',
	'lantern',
	'ember',
	'ember-ink'
] as const;
export type Token = (typeof TOKENS)[number];

export const PALETTES: Record<Scheme, Record<Token, string>> = {
	night: {
		'night-0': '#070a15',
		'night-1': '#0b1020',
		'night-2': '#10172c',
		'night-3': '#172039',
		'night-4': '#212b4a',
		ink: '#e8eaf1',
		'ink-2': '#aab2c6',
		'ink-3': '#7d88a6',
		'ink-prose': '#d5d9e4',
		line: 'rgb(170 185 230 / 0.11)',
		'line-strong': 'rgb(170 185 230 / 0.2)',
		firefly: '#d8f26a',
		'firefly-ink': '#0b1020',
		'firefly-line': '#d8f26a',
		lantern: '#f2b65e',
		ember: '#f4806b',
		'ember-ink': '#ffc4b8'
	},
	day: {
		'night-0': '#ffffff',
		'night-1': '#f1f4f9',
		'night-2': '#ffffff',
		'night-3': '#e5eaf3',
		'night-4': '#d6dde9',
		ink: '#121a33',
		'ink-2': '#434e6b',
		'ink-3': '#5b6684',
		'ink-prose': '#1f2740',
		line: 'rgb(30 45 95 / 0.1)',
		'line-strong': 'rgb(30 45 95 / 0.2)',
		firefly: '#c6e35a',
		'firefly-ink': '#121a33',
		'firefly-line': '#476300',
		lantern: '#8a5200',
		ember: '#b0381f',
		'ember-ink': '#8f2a15'
	}
};

/**
 * The dusk band's two blues for the header in the solid background (by day, the sky), and its
 * creatures: the firefly glow at night, the butterflies' ink by day. DESIGN.md names in the keys'
 * comments: dusk-high, dusk-mid, firefly-glow; day-dusk-high, day-dusk-mid, day-creature-ink.
 */
export const BAND: Record<Scheme, { high: string; mid: string; creature: string }> = {
	night: { high: '#1a2453', mid: '#111a3a', creature: 'rgb(216 242 106 / 0.45)' },
	day: { high: '#a8c4e8', mid: '#cddff3', creature: '#24305a' }
};

export interface Rgb {
	r: number;
	g: number;
	b: number;
}

/** A token's value as a color: `#rrggbb`, or `rgb(r g b / a)` mixed over `ground` like a browser would. */
export function resolveColor(value: string, ground: Rgb): Rgb {
	const hex = /^#([0-9a-f]{6})$/i.exec(value);
	if (hex) {
		const n = Number.parseInt(hex[1]!, 16);
		return { r: n >> 16, g: (n >> 8) & 0xff, b: n & 0xff };
	}
	const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)$/.exec(value);
	if (!rgb) throw new Error(`Not a color: ${value}`);
	const a = rgb[4] === undefined ? 1 : Number(rgb[4]);
	const mix = (c: string, g: number) => Math.round(Number(c) * a + g * (1 - a));
	return { r: mix(rgb[1]!, ground.r), g: mix(rgb[2]!, ground.g), b: mix(rgb[3]!, ground.b) };
}

/** Whether a background is light: its relative luminance is above the middle. */
export function isLight({ r, g, b }: Rgb) {
	const lin = (c: number) => {
		const s = c / 255;
		return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.4;
}

/**
 * The scheme for a choice. `auto` asks the terminal's background (when it answered), then
 * COLORFGBG (set by some terminals: "15;0" is light text on dark), and falls back to night, the
 * home of the world.
 */
export function pickScheme(
	choice: ThemeChoice,
	terminalBackground: Rgb | undefined,
	env: NodeJS.ProcessEnv
): Scheme {
	if (choice !== 'auto') return choice;
	if (terminalBackground) return isLight(terminalBackground) ? 'day' : 'night';
	const bg = env.COLORFGBG?.split(';').at(-1);
	if (bg !== undefined && /^\d+$/.test(bg)) return [7, 15].includes(Number(bg)) ? 'day' : 'night';
	return 'night';
}

const hex = ({ r, g, b }: Rgb) =>
	`#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;

export interface ThemeOptions {
	scheme: Scheme;
	background: Background;
	mode: TerminalColorMode;
	/** The terminal's own background, when it said; transparent mode mixes hairlines over it. */
	terminalBackground?: Rgb;
}

export type Style = TextAttributes & { fg?: Token; bg?: Token };

export interface Theme extends ThemeOptions {
	colors: Record<Token, Rgb>;
	/** Text in a style: `theme.paint('3 new', { fg: 'firefly-ink', bg: 'firefly' })`. */
	paint: (text: string, style: Style) => string;
	/** Shorthand for a foreground token. */
	fg: (token: Token, text: string) => string;
	/** A raised fill (a selected row, a panel) in the solid background; nothing in the transparent one. */
	raised: (token: Token, text: string) => string;
	band: { high: (text: string) => string; mid: (text: string) => string; creature: string };
	/** What to write when the TUI starts and stops: paints and gives back the terminal's ground. */
	enter: string;
	leave: string;
	markdown: MarkdownTheme;
	editor: EditorTheme;
	selectList: SelectListTheme;
}

export function createTheme(options: ThemeOptions): Theme {
	const { scheme, background, mode, terminalBackground } = options;
	const palette = PALETTES[scheme];
	const ownGround = resolveColor(palette['night-1'], { r: 0, g: 0, b: 0 });
	const ground =
		background === 'transparent' && terminalBackground ? terminalBackground : ownGround;
	const colors = Object.fromEntries(
		TOKENS.map((token) => [token, resolveColor(palette[token], ground)])
	) as Record<Token, Rgb>;
	const color = (token: Token) => {
		const { r, g, b } = colors[token];
		return rgbColor(r, g, b);
	};
	const paint = (text: string, { fg, bg, ...attrs }: Style) =>
		styleText(text, { ...attrs, fg: fg && color(fg), bg: bg && color(bg) }, mode);
	const fg = (token: Token, text: string) => paint(text, { fg: token });
	const solid = background === 'solid';
	const bandColor = (value: string) => {
		const { r, g, b } = resolveColor(value, ground);
		return rgbColor(r, g, b);
	};
	const band = BAND[scheme];
	const selectList: SelectListTheme = {
		selectedPrefix: (t) => fg('firefly-line', t),
		selectedText: (t) => fg('ink', t),
		description: (t) => fg('ink-3', t),
		scrollInfo: (t) => fg('ink-3', t),
		noMatch: (t) => fg('ink-3', t)
	};
	return {
		...options,
		colors,
		paint,
		fg,
		raised: (token, text) => (solid ? paint(text, { bg: token }) : text),
		band: {
			high: (t) => (solid ? styleText(t, { bg: bandColor(band.high) }, mode) : t),
			mid: (t) => (solid ? styleText(t, { bg: bandColor(band.mid) }, mode) : t),
			creature: band.creature
		},
		// OSC 10/11 set the default foreground and background; 110/111 give the terminal's back.
		enter: solid ? `\x1b]10;${hex(colors.ink)}\x07\x1b]11;${hex(colors['night-1'])}\x07` : '',
		leave: solid ? '\x1b]110\x07\x1b]111\x07' : '',
		markdown: {
			heading: (t) => paint(t, { fg: 'ink', bold: true }),
			// pi-tui underlines links itself.
			link: (t) => fg('ink', t),
			linkUrl: (t) => fg('ink-3', t),
			code: (t) => fg('ink', t),
			codeBlock: (t) => fg('ink-prose', t),
			codeBlockBorder: (t) => fg('line-strong', t),
			quote: (t) => fg('ink-2', t),
			quoteBorder: (t) => fg('line-strong', t),
			hr: (t) => fg('line', t),
			listBullet: (t) => fg('ink-3', t),
			bold: (t) => paint(t, { bold: true }),
			italic: (t) => paint(t, { italic: true }),
			strikethrough: (t) => paint(t, { strikethrough: true }),
			underline: (t) => paint(t, { underline: true })
		},
		editor: { borderColor: (t) => fg('line-strong', t), selectList },
		selectList
	};
}

/** The day palette's names in DESIGN.md: `day-night-1`, `day-ink`, … */
export const designName = (scheme: Scheme, token: Token) =>
	scheme === 'day' ? `day-${token}` : token;
