/**
 * Renders Hotaru's brand assets from the character art in brand/source/:
 * app and extension icons, iOS launch screens, social cards and the GitHub social preview.
 *
 *   node brand/generate.ts
 *
 * Needs ImageMagick (`magick`) and a Chromium for the cards: CHROME, or Playwright's
 * headless shell (`pnpm exec playwright install chromium-headless-shell`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SPLASH_SCREENS } from '../apps/web/src/lib/brand/splash-screens.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = (name: string) => join(root, 'brand/source', name);
const web = join(root, 'apps/web/static');
const extension = join(root, 'apps/extension/public/icon');
/** The night ground at the edge of the art, so padding blends in. */
const GROUND = 'rgb(0,11,39)';
const PNG = ['-strip', '-alpha', 'off', '-depth', '8', '-define', 'png:compression-level=9'];

function magick(...args: string[]) {
	execFileSync('magick', args, { stdio: 'inherit' });
}

function icon(out: string, size: number, art = source('icon.webp')) {
	magick(art, '-filter', 'Lanczos', '-resize', `${size}x${size}`, ...PNG, out);
}

/** Maskable icons crop to a circle of 80%, so the whole character sits inside it. */
function maskable(out: string, size: number) {
	const inner = Math.round(size * 0.8);
	magick(
		...['-size', `${size}x${size}`, `xc:${GROUND}`],
		...['(', source('icon.webp'), '-filter', 'Lanczos', '-resize', `${inner}x${inner}`, ')'],
		...['-gravity', 'center', '-composite', ...PNG, out]
	);
}

function cover(art: string, out: string, width: number, height: number) {
	magick(
		art,
		...['-filter', 'Lanczos', '-resize', `${width}x${height}^`],
		...['-gravity', 'center', '-extent', `${width}x${height}`],
		...['-strip', '-sampling-factor', '4:2:0', '-quality', '78', '-interlace', 'Plane', out]
	);
}

/** The art's night sky without the character: top and bottom colors of brand/source/portrait.webp. */
function sky(out: string, width: number, height: number) {
	magick(
		...['-size', `${width}x${height}`, 'gradient:#04101F-#03192D'],
		...['-strip', '-sampling-factor', '4:2:0', '-quality', '78', '-interlace', 'Plane', out]
	);
}

function chrome() {
	if (process.env.CHROME) return process.env.CHROME;
	const cache = join(homedir(), 'Library/Caches/ms-playwright');
	const shells = existsSync(cache)
		? readdirSync(cache).filter((name) => name.startsWith('chromium_headless_shell-'))
		: [];
	for (const shell of shells.sort().reverse()) {
		for (const platform of ['mac-arm64', 'mac-x64', 'linux64']) {
			const binary = join(
				cache,
				shell,
				`chrome-headless-shell-${platform}`,
				'chrome-headless-shell'
			);
			if (existsSync(binary)) return binary;
		}
	}
	throw new Error('No Chromium found: set CHROME or install Playwright’s headless shell.');
}

function card(out: string, width: number, height: number) {
	execFileSync(chrome(), [
		'--hide-scrollbars',
		'--allow-file-access-from-files',
		'--virtual-time-budget=3000',
		`--window-size=${width},${height}`,
		`--screenshot=${out}`,
		`file://${join(root, 'brand/card.html')}`
	]);
	magick(out, '-strip', '-quality', '95', out);
}

// App icons
icon(join(web, 'icons/icon-512.png'), 512);
icon(join(web, 'icons/icon-192.png'), 192);
icon(join(web, 'icons/apple-touch-icon.png'), 180);
maskable(join(web, 'icons/maskable-512.png'), 512);
// The extension's toolbar sizes (16, 32) keep the simple firefly: the character is too fine there.
for (const size of [48, 96, 128]) icon(join(extension, `${size}.png`), size);

// iOS launch screens
const splash = join(web, 'splash');
rmSync(splash, { recursive: true, force: true });
mkdirSync(splash);
for (const screen of SPLASH_SCREENS) {
	if (screen.plain) {
		sky(join(web, screen.href), screen.width, screen.height);
		continue;
	}
	const art = source(screen.orientation === 'portrait' ? 'portrait.webp' : 'landscape.webp');
	cover(art, join(web, screen.href), screen.width, screen.height);
}

// Social cards
mkdirSync(join(web, 'social'), { recursive: true });
card(join(web, 'social/og.png'), 1200, 630);
card(join(web, 'social/x.png'), 1200, 600);
card(join(root, 'brand/github-social-preview.png'), 1280, 640);
