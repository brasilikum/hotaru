/**
 * Loads the new version after a deploy (SI-581), service worker included.
 *
 * The worker skips waiting and claims open pages (SI-580). So Reload asks the browser to look for
 * a new worker and waits until it takes the page over, then reloads, on the new version's files.
 * app.html already reloads a page that loaded under a worker when a new one takes over; then this
 * leaves the reload to it, so there is only one. When no new worker comes (no worker support, the
 * worker didn't change, or it took too long), this reloads the page right away.
 */

/** The parts of `navigator.serviceWorker` this needs, so tests can stand in for it. */
export type Workers = Pick<
	ServiceWorkerContainer,
	'controller' | 'getRegistration' | 'addEventListener' | 'removeEventListener'
>;

type Options = {
	/** `navigator.serviceWorker`; undefined where the browser has none. */
	workers: Workers | undefined;
	/** Loads the page again: `location.reload`. */
	reload: () => void;
	/** Whether app.html reloads the page when a new worker takes over (data-reloads-on-takeover). */
	reloadsOnTakeover: boolean;
	/** How long to wait for a new worker to take over. */
	timeout?: number;
};

export async function reloadIntoNewVersion({
	workers,
	reload,
	reloadsOnTakeover,
	timeout = 5000
}: Options) {
	// Without a worker in control there's nothing to hand over, and app.html doesn't listen.
	if (!workers?.controller) return reload();

	// Listen before asking: a quick worker can take over before update() returns.
	let changed = false;
	let tookOver = () => {};
	const takeover = new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => resolve(false), timeout);
		tookOver = () => {
			changed = true;
			clearTimeout(timer);
			resolve(true);
		};
	});
	workers.addEventListener('controllerchange', tookOver);

	let coming = false;
	try {
		const registration = await workers.getRegistration();
		await registration?.update();
		coming = Boolean(registration?.installing || registration?.waiting);
	} catch {
		// Offline, or the new worker script failed: the page still reloads, on its own.
	}

	const took = changed || (coming && (await takeover));
	workers.removeEventListener('controllerchange', tookOver);
	if (!took || !reloadsOnTakeover) reload();
}
