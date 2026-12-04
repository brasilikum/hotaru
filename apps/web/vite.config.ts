/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';

// adapter-node bundles everything except this app's `dependencies`. The workspace packages
// (@hotaru/core, @hotaru/sdk) get bundled; native and heavy modules they use (better-sqlite3,
// drizzle-orm) must be listed in apps/web/package.json `dependencies` to stay external.
export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter(),
			// How often an open page asks for the deployed version, besides when it comes back into
			// view (SI-581, UpdatePrompt.svelte). The version itself is the build's time: self-hosters
			// set nothing.
			version: { pollInterval: 3 * 60_000 }
		})
	],
	// Tests run in UTC so a date's expected day never depends on where they run. Specs that check
	// formatting for a far zone stub TZ themselves.
	test: { env: { TZ: 'UTC' } }
});
