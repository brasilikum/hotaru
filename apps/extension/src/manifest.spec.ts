/**
 * Builds both extensions from the one codebase and checks what they ask the browser for
 * (SI-570): without the badge opt-in, only activeTab and, later, your Hotaru's host.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type Manifest = Record<string, unknown> & {
	permissions?: string[];
	host_permissions?: string[];
	optional_host_permissions?: string[];
	content_scripts?: unknown[];
};

const root = join(import.meta.dirname, '..');
const manifests: Record<'chrome' | 'firefox', Manifest> = {} as never;
let outDir = '';

/** WXT's build, in a Node of its own: inside Vitest's module graph WXT can't load. */
const BUILD = `
import { build } from 'wxt';
const [root, outDir, browser] = process.argv.slice(1);
const noop = () => {};
const logger = { debug: noop, log: noop, info: noop, success: noop, warn: console.warn, error: console.error, fatal: console.error };
await build({ root, outDir, browser, logger });
`;

beforeAll(async () => {
	outDir = await mkdtemp(join(tmpdir(), 'hotaru-extension-'));
	for (const browser of ['chrome', 'firefox'] as const) {
		await promisify(execFile)(
			process.execPath,
			['--input-type=module', '-e', BUILD, root, outDir, browser],
			{ cwd: root }
		);
		manifests[browser] = JSON.parse(
			await readFile(join(outDir, `${browser}-mv3`, 'manifest.json'), 'utf8')
		) as Manifest;
	}
}, 120_000);

afterAll(async () => {
	if (outDir) await rm(outDir, { recursive: true, force: true });
});

describe.each(['chrome', 'firefox'] as const)('the %s manifest', (browser) => {
	it('is Manifest V3 with a popup, the options page and a shortcut', () => {
		const m = manifests[browser];
		expect(m.manifest_version).toBe(3);
		expect(m.action).toMatchObject({ default_popup: 'popup.html' });
		expect(m.options_ui).toMatchObject({ page: 'options.html', open_in_tab: true });
		expect(m.commands).toHaveProperty('_execute_action.suggested_key');
	});

	it('asks for no host and runs no script on pages at install', () => {
		const m = manifests[browser];
		expect(m.permissions?.sort()).toEqual(['activeTab', 'contextMenus', 'scripting', 'storage']);
		expect(m.host_permissions ?? []).toEqual([]);
		expect(m.content_scripts ?? []).toEqual([]);
		// Hosts are asked for at runtime: the instance on save, all sites for the badge opt-in.
		expect(m.optional_host_permissions).toEqual(['<all_urls>']);
	});
});

it('gives Firefox an add-on ID and a background script instead of a service worker', () => {
	expect(manifests.firefox.browser_specific_settings).toMatchObject({
		gecko: { id: 'hotaru@kogakure' }
	});
	expect(manifests.firefox.background).toEqual({ scripts: ['background.js'] });
	expect(manifests.chrome.background).toEqual({ service_worker: 'background.js' });
});
