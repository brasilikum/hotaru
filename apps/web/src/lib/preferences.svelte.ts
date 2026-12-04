/**
 * Reading preferences for this device: text size, theme, motion in the band and the stream's
 * layout.
 * They live in localStorage, because they belong to the screen (an iPad on the couch reads
 * differently from a desktop), not to the account. app.html applies the text size, the theme and
 * the stream layout before the first paint.
 */
import { browser } from '$app/env';

export const STORAGE_KEY = 'hotaru:preferences';
export const TEXT_SCALE = { min: 0.875, max: 1.375, step: 0.0625, default: 1 } as const;

export type StreamLayout = 'list' | 'grid' | 'masonry';
const LAYOUTS: StreamLayout[] = ['list', 'grid', 'masonry'];

/** Day or night, or whatever the device prefers. */
export type Theme = 'system' | 'day' | 'night';
const THEMES: Theme[] = ['system', 'day', 'night'];

type Stored = {
	textScale?: number;
	theme?: Theme;
	fireflies?: boolean;
	streamLayout?: StreamLayout;
};

function read(): Stored {
	if (!browser) return {};
	try {
		return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Stored;
	} catch {
		return {};
	}
}

const clampScale = (value: unknown) =>
	typeof value === 'number' && Number.isFinite(value)
		? Math.min(TEXT_SCALE.max, Math.max(TEXT_SCALE.min, value))
		: TEXT_SCALE.default;

class Preferences {
	textScale = $state<number>(TEXT_SCALE.default);
	theme = $state<Theme>('system');
	/** Whether the device prefers light. Kept current while the page is open. */
	#prefersDay = $state(false);
	/**
	 * Fireflies at night, butterflies by day, moving in the top band. Off, they stand still.
	 * The name stays from when there was only night, so stored settings keep working.
	 */
	fireflies = $state(true);
	/** One column of cards, a grid across the full width, or a masonry wall of images (SI-552). */
	streamLayout = $state<StreamLayout>('list');

	constructor() {
		const stored = read();
		this.textScale = clampScale(stored.textScale);
		this.theme = THEMES.includes(stored.theme as Theme) ? (stored.theme as Theme) : 'system';
		if (browser) {
			const light = window.matchMedia('(prefers-color-scheme: light)');
			this.#prefersDay = light.matches;
			light.addEventListener('change', (event) => (this.#prefersDay = event.matches));
		}
		this.fireflies = stored.fireflies ?? true;
		this.streamLayout = LAYOUTS.includes(stored.streamLayout as StreamLayout)
			? (stored.streamLayout as StreamLayout)
			: 'list';
	}

	/** The theme on screen: the reader's choice, or the device's when they chose System. */
	get appearance(): 'day' | 'night' {
		if (this.theme === 'system') return this.#prefersDay ? 'day' : 'night';
		return this.theme;
	}

	/** Applies the text size, theme and stream layout to the page and stores them. Call from an effect. */
	persist() {
		if (!browser) return;
		const root = document.documentElement;
		root.style.setProperty('--text-scale', String(this.textScale));
		applyTheme(this.appearance);
		root.dataset.streamLayout = this.streamLayout;
		try {
			localStorage.setItem(
				STORAGE_KEY,
				JSON.stringify({
					textScale: this.textScale,
					theme: this.theme,
					fireflies: this.fireflies,
					streamLayout: this.streamLayout
				})
			);
		} catch {
			// Private mode or blocked storage: the setting still applies until the page reloads.
		}
	}
}

/**
 * Puts the theme on the page: the tokens (data-theme), the browser's own controls
 * (color-scheme) and the browser chrome around the page (theme-color). app.html does the same
 * before the first paint.
 */
function applyTheme(appearance: 'day' | 'night') {
	const root = document.documentElement;
	root.dataset.theme = appearance;
	const ground = getComputedStyle(root).getPropertyValue('--night-1').trim();
	document.querySelector('meta[name="theme-color"]')?.setAttribute('content', ground);
	document
		.querySelector('meta[name="color-scheme"]')
		?.setAttribute('content', appearance === 'day' ? 'light' : 'dark');
}

export const preferences = new Preferences();
