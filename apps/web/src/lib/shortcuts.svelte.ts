/**
 * Keyboard shortcuts of the current page (the stream's j/k, for example). The app shell runs
 * them alongside its own (1, 2, 3, ?) and lists them in the "?" dialog.
 */
export interface PageShortcut {
	/** KeyboardEvent.key, e.g. "j", "A" (with Shift) or "Enter". */
	key: string;
	/** Shown in the help dialog. */
	label: string;
	/** Return false to leave the key to the browser (e.g. Enter on a focused link). */
	run: (event: KeyboardEvent) => boolean | void;
}

class Shortcuts {
	page = $state<PageShortcut[]>([]);
}

export const shortcuts = new Shortcuts();

/** Registers a page's shortcuts for as long as the calling component lives. */
export function usePageShortcuts(list: () => PageShortcut[]) {
	$effect(() => {
		shortcuts.page = list();
		return () => {
			shortcuts.page = [];
		};
	});
}

/** True while the user types in a field, where single-key shortcuts must not fire. */
export function isTyping(target: EventTarget | null) {
	return (
		target instanceof HTMLElement &&
		(target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
	);
}
