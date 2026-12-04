import { invalidateAll } from '$app/navigation';
import { HotaruApiError } from '@hotaru/sdk';

/** A problem the page found before asking the server, with a message for people. */
export class FormProblem extends Error {}

/** What went wrong, for people: the page's or the server's own words when there are some. */
export const apiMessage = (e: unknown, fallback = 'Couldn’t save that. Try again.') =>
	e instanceof FormProblem
		? e.message
		: e instanceof HotaruApiError
			? (e.detail ?? e.message)
			: fallback;

/**
 * A form that saves through the SDK (SI-558): whether it's sending, what it saved and what
 * went wrong, shown until the next try. After a success, the page's data loads again, as a
 * SvelteKit form action did.
 */
export class Submission<T = true> {
	pending = $state(false);
	/** The last success's result, or null before one and after a failure. */
	result = $state<T | null>(null);
	message = $state('');

	/** Runs `call` unless one is running; returns its result, or null when it failed. */
	async run(call: () => Promise<T>, options: { reload?: boolean } = {}): Promise<T | null> {
		if (this.pending) return null;
		this.pending = true;
		this.message = '';
		this.result = null;
		try {
			const result = await call();
			if (options.reload !== false) await invalidateAll();
			this.result = result;
			return result;
		} catch (e) {
			this.message = apiMessage(e);
			return null;
		} finally {
			this.pending = false;
		}
	}

	/** A form's submit handler: stops the browser posting it and runs `call` with its fields. */
	handle(call: (data: FormData, form: HTMLFormElement) => Promise<T>) {
		return (event: SubmitEvent) => {
			event.preventDefault();
			const form = event.currentTarget as HTMLFormElement;
			void this.run(() => call(new FormData(form), form));
		};
	}

	get saved() {
		return this.result !== null;
	}
}
