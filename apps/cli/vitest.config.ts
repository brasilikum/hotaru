import { defineConfig } from 'vitest/config';

// Tests run in UTC so a date's expected day never depends on where they run. Specs that check
// formatting for a far zone stub TZ themselves.
export default defineConfig({
	test: { env: { TZ: 'UTC' } }
});
