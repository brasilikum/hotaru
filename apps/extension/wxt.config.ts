import { fileURLToPath } from 'node:url';
import { defineConfig } from 'wxt';

/**
 * The Hotaru browser extension (SI-570): finds the feeds on a page and follows them on your
 * Hotaru server. `wxt build` makes the Chrome extension, `wxt build -b firefox` the Firefox one;
 * both are Manifest V3.
 */
export default defineConfig({
	srcDir: 'src',
	modules: ['@wxt-dev/module-svelte'],
	// Imports are written out, as everywhere else in the repo.
	imports: false,
	// WXT builds Firefox as MV2 unless told; the permission model below needs MV3 everywhere.
	manifestVersion: 3,
	// `wxt zip -b firefox` also makes the sources zip that addons.mozilla.org asks for. The
	// extension imports packages/sdk, so the zip starts at the repo root and holds exactly what a
	// reviewer needs to rebuild it: this app, the SDK and the workspace's root files (REVIEW.md).
	zip: {
		// hotaru-0.1.0-firefox.zip, hotaru-0.1.0-chrome.zip, hotaru-0.1.0-sources.zip
		name: 'hotaru',
		sourcesRoot: fileURLToPath(new URL('../..', import.meta.url)),
		// .npmrc and .nvmrc start with a dot; every other hidden path is excluded below.
		dotSources: true,
		includeSources: [
			'package.json',
			'pnpm-lock.yaml',
			'pnpm-workspace.yaml',
			// packages/sdk/tsconfig.json extends it, and Vite reads that when it compiles the SDK.
			'tsconfig.base.json',
			'.npmrc',
			'.nvmrc',
			'apps/extension/{package.json,README.md,REVIEW.md,tsconfig.json,vitest.config.ts,wxt.config.ts}',
			'apps/extension/{public,src}/**',
			'packages/sdk/{package.json,tsconfig.json}',
			'packages/sdk/src/**'
		],
		excludeSources: [
			'apps/extension/.output/**',
			'apps/extension/.wxt/**',
			'**/.DS_Store',
			'**/.env*'
		]
	},
	manifest: ({ browser }) => ({
		name: 'Hotaru',
		description: 'Finds the feeds on a page and follows them in your Hotaru.',
		// Nothing here warns at install. activeTab reads the page only when you click the icon or
		// press the shortcut; scripting runs that read. Hosts are asked for later, one at a time.
		permissions: ['activeTab', 'scripting', 'storage', 'contextMenus'],
		// Your Hotaru server, asked for when you save the settings, and every site, asked for
		// only when you turn on the badge on every page.
		optional_host_permissions: ['<all_urls>'],
		commands: {
			_execute_action: {
				suggested_key: { default: 'Alt+Shift+H' },
				description: 'Find the feeds on this page'
			}
		},
		...(browser === 'firefox'
			? {
					browser_specific_settings: {
						gecko: {
							// Mozilla ties the signed add-on to this ID for good. It only looks like an email.
							id: 'hotaru@kogakure',
							strict_min_version: '140.0',
							// The page's address goes to the Hotaru server you set up when you open the popup.
							data_collection_permissions: { required: ['browsingActivity'] }
						}
					}
				}
			: {})
	})
});
