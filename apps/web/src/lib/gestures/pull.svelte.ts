/**
 * Pull down at the top of a scrolling area to run an action: load new items in the stream,
 * go back from an article. Touch only; a mouse never starts it.
 *
 * The listeners are passive, so scrolling never waits for them. Native overscroll is turned off
 * on the scrolling area instead (`overscroll-behavior-y: none`): at the top, a pull moves only
 * the indicator, not a rubber band or the browser's own pull to reload.
 */

/** How far the indicator can travel, in px. */
const MAX = 120;
/** Past this distance (after resistance), letting go runs the action. */
export const PULL_THRESHOLD = 60;
/** Finger travel before the gesture decides between a pull and anything else. */
const SLOP = 6;

/** Rubber band: the further the finger goes, the less the indicator follows. */
const resist = (dy: number) => MAX * (1 - 1 / ((dy * 0.8) / MAX + 1));

export interface PullOptions {
	/** The element that scrolls. Left out, the page itself. */
	scroller?: () => Element | null | undefined;
	/** Whether a pull may start now, e.g. not while the reader or a dialog is open. */
	enabled?: () => boolean;
	/** Runs when the pull is let go past the threshold. The indicator waits while it runs. */
	onpull: () => unknown;
}

export class Pull {
	/** How far the indicator has come down, in px. */
	distance = $state(0);
	/** Past the threshold: letting go now runs the action. */
	armed = $state(false);
	/** The action is running. */
	busy = $state(false);
	/** The finger is down and pulling (the indicator follows without easing). */
	dragging = $state(false);

	#options: PullOptions;

	constructor(options: PullOptions) {
		this.#options = options;
	}

	#scrollTop() {
		const scroller = this.#options.scroller?.() ?? document.scrollingElement;
		return scroller?.scrollTop ?? 0;
	}

	/** Listens for touches on the target (the page's window, or the scrolling element). */
	listen(target: Window | HTMLElement) {
		let startX = 0;
		let startY = 0;
		/** null: undecided; true: pulling; false: not this gesture. */
		let pulling: boolean | null = false;

		const reset = () => {
			pulling = false;
			this.dragging = false;
			this.armed = false;
			if (!this.busy) this.distance = 0;
		};

		const start = (event: TouchEvent) => {
			pulling = false;
			if (this.busy || event.touches.length !== 1) return;
			if (this.#options.enabled && !this.#options.enabled()) return;
			if (document.querySelector('dialog[open]')) return;
			if (this.#scrollTop() > 0) return;
			const touch = event.touches[0]!;
			startX = touch.clientX;
			startY = touch.clientY;
			pulling = null;
		};

		const move = (event: TouchEvent) => {
			if (pulling === false) return;
			const touch = event.touches[0];
			if (!touch || event.touches.length !== 1) return reset();
			const dx = touch.clientX - startX;
			const dy = touch.clientY - startY;
			if (pulling === null) {
				if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
				// Up, or sideways (a carousel, a wide code block): not a pull.
				if (dy <= 0 || Math.abs(dx) > dy) return reset();
				pulling = true;
				this.dragging = true;
			}
			// The page scrolled after all (no overscroll-behavior support): let it.
			if (this.#scrollTop() > 0) return reset();
			this.distance = resist(Math.max(0, dy));
			this.armed = this.distance >= PULL_THRESHOLD;
		};

		const end = async () => {
			if (pulling !== true) return reset();
			const run = this.armed;
			reset();
			if (!run) return;
			this.busy = true;
			this.distance = PULL_THRESHOLD;
			try {
				await this.#options.onpull();
			} finally {
				this.busy = false;
				this.distance = 0;
			}
		};

		const cancel = () => reset();

		// The scrolling element drops native overscroll at its edges (see the top of this file).
		const scroller =
			target instanceof HTMLElement ? target : (document.documentElement as HTMLElement);
		const before = scroller.style.overscrollBehaviorY;
		scroller.style.overscrollBehaviorY = 'none';

		const passive = { passive: true } as const;
		target.addEventListener('touchstart', start as EventListener, passive);
		target.addEventListener('touchmove', move as EventListener, passive);
		target.addEventListener('touchend', end as EventListener, passive);
		target.addEventListener('touchcancel', cancel, passive);
		return () => {
			scroller.style.overscrollBehaviorY = before;
			target.removeEventListener('touchstart', start as EventListener);
			target.removeEventListener('touchmove', move as EventListener);
			target.removeEventListener('touchend', end as EventListener);
			target.removeEventListener('touchcancel', cancel);
			reset();
		};
	}
}
