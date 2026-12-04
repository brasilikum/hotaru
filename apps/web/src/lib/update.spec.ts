import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reloadIntoNewVersion, type Workers } from './update.ts';

/** A stand-in for navigator.serviceWorker: `update` decides what the browser finds. */
function fakeWorkers(update: (registration: Record<string, unknown>) => Promise<void> | void) {
	const listeners = new Set<() => void>();
	const registration: Record<string, unknown> = { installing: null, waiting: null };
	registration.update = vi.fn(async () => update(registration));
	const workers = {
		controller: {},
		getRegistration: vi.fn(async () => registration),
		addEventListener: (_: string, listener: () => void) => listeners.add(listener),
		removeEventListener: (_: string, listener: () => void) => listeners.delete(listener)
	} as unknown as Workers;
	const takeOver = () => listeners.forEach((listener) => listener());
	return { workers, registration, takeOver, listeners };
}

describe('reloadIntoNewVersion', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('reloads at once without service workers', async () => {
		const reload = vi.fn();
		await reloadIntoNewVersion({ workers: undefined, reload, reloadsOnTakeover: false });
		expect(reload).toHaveBeenCalledOnce();
	});

	it('reloads at once when no worker controls the page', async () => {
		const reload = vi.fn();
		const { workers } = fakeWorkers(() => {});
		await reloadIntoNewVersion({
			workers: { ...workers, controller: null },
			reload,
			reloadsOnTakeover: false
		});
		expect(reload).toHaveBeenCalledOnce();
		expect(workers.getRegistration).not.toHaveBeenCalled();
	});

	it('reloads itself when the worker is already the newest', async () => {
		const reload = vi.fn();
		const { workers, registration, listeners } = fakeWorkers(() => {});
		await reloadIntoNewVersion({ workers, reload, reloadsOnTakeover: true });
		expect(registration.update).toHaveBeenCalledOnce();
		expect(reload).toHaveBeenCalledOnce();
		expect(listeners.size).toBe(0);
	});

	it('leaves the reload to app.html when a new worker takes over', async () => {
		const reload = vi.fn();
		const { workers, takeOver, listeners } = fakeWorkers((registration) => {
			registration.installing = {};
		});
		const done = reloadIntoNewVersion({ workers, reload, reloadsOnTakeover: true });
		await vi.advanceTimersByTimeAsync(100);
		takeOver();
		await done;
		expect(reload).not.toHaveBeenCalled();
		expect(listeners.size).toBe(0);
	});

	it('reloads itself after the takeover when app.html doesn’t listen (a first-visit page)', async () => {
		const reload = vi.fn();
		const { workers, takeOver } = fakeWorkers((registration) => {
			registration.installing = {};
		});
		const done = reloadIntoNewVersion({ workers, reload, reloadsOnTakeover: false });
		await vi.advanceTimersByTimeAsync(100);
		expect(reload).not.toHaveBeenCalled();
		takeOver();
		await done;
		expect(reload).toHaveBeenCalledOnce();
	});

	it('leaves the reload to app.html when the worker took over before update() returned', async () => {
		const reload = vi.fn();
		const { workers, takeOver } = fakeWorkers(() => takeOver());
		await reloadIntoNewVersion({ workers, reload, reloadsOnTakeover: true });
		expect(reload).not.toHaveBeenCalled();
	});

	it('reloads itself when a new worker never takes over', async () => {
		const reload = vi.fn();
		const { workers } = fakeWorkers((registration) => {
			registration.installing = {};
		});
		const done = reloadIntoNewVersion({ workers, reload, reloadsOnTakeover: true, timeout: 5000 });
		await vi.advanceTimersByTimeAsync(4999);
		expect(reload).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await done;
		expect(reload).toHaveBeenCalledOnce();
	});

	it('still reloads when the update check fails', async () => {
		const reload = vi.fn();
		const { workers } = fakeWorkers(() => Promise.reject(new TypeError('offline')));
		await reloadIntoNewVersion({ workers, reload, reloadsOnTakeover: true });
		expect(reload).toHaveBeenCalledOnce();
	});
});
