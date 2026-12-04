import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

// Tests run in UTC so a date's expected day never depends on where they run. Specs that check
// formatting for a far zone stub TZ themselves.
export default defineConfig({
	plugins: [WxtVitest()],
	test: { include: ['src/**/*.spec.ts'], env: { TZ: 'UTC' } }
});
