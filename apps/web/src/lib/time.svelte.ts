import { browser } from '$app/env';

/** The current time, updated every 30 seconds, so relative times on a page stay true. */
class Clock {
	now = $state(Date.now());

	constructor() {
		if (browser) setInterval(() => (this.now = Date.now()), 30_000);
	}
}

export const clock = new Clock();
