/**
 * Sorting the Sources table by a column. The choice is kept per device in localStorage, like
 * the reading preferences: a desktop for triage may sort by status, an iPad by name.
 */
import { browser } from '$app/env';

export type SortColumn =
	'source' | 'status' | 'lastFetchedAt' | 'nextFetchAt' | 'interval' | 'lastItemAt';
export type SortDirection = 'asc' | 'desc';
export type Sort = { column: SortColumn; direction: SortDirection };

export const DEFAULT_SORT: Sort = { column: 'source', direction: 'asc' };
const STORAGE_KEY = 'hotaru:sources-sort';

/**
 * The direction of the first click on a column: names A to Z, status worst first, the last
 * check and the newest item most recent first, the next check soonest first, intervals
 * shortest first. A second click reverses it.
 */
export const FIRST_DIRECTION: Record<SortColumn, SortDirection> = {
	source: 'asc',
	status: 'desc',
	lastFetchedAt: 'desc',
	nextFetchAt: 'asc',
	interval: 'asc',
	lastItemAt: 'desc'
};

/** Status from healthy to broken, so ascending is OK first and descending dead first. */
const SEVERITY: Record<string, number> = { ok: 0, hibernating: 1, failing: 2, dead: 3 };

type Sortable = {
	title: string;
	status: string;
	lastFetchedAt: Date | null;
	nextFetchAt: Date | null;
	fetchIntervalSeconds: number | null;
	lastItemAt: Date | null;
};

/** The value to compare. Null sorts last in both directions. */
function key(s: Sortable, column: SortColumn): string | number | null {
	switch (column) {
		case 'source':
			return s.title.toLocaleLowerCase();
		case 'status':
			return SEVERITY[s.status] ?? 4;
		case 'lastFetchedAt':
			return s.lastFetchedAt?.getTime() ?? null;
		case 'nextFetchAt':
			// Never fetched: due now, before everything scheduled.
			return s.nextFetchAt?.getTime() ?? 0;
		case 'interval':
			return s.fetchIntervalSeconds;
		case 'lastItemAt':
			return s.lastItemAt?.getTime() ?? null;
	}
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** A sorted copy. Ties go by name, A to Z. */
export function sortSources<T extends Sortable>(list: T[], sort: Sort): T[] {
	const sign = sort.direction === 'asc' ? 1 : -1;
	return [...list].sort((a, b) => {
		const x = key(a, sort.column);
		const y = key(b, sort.column);
		if (x !== y) {
			if (x === null) return 1;
			if (y === null) return -1;
			const order = typeof x === 'string' ? collator.compare(x, y as string) : x - (y as number);
			if (order) return order * sign;
		}
		return collator.compare(a.title, b.title);
	});
}

/** Clicking a column: sort by it, or reverse it when it is the sorted one. */
export function toggleSort(current: Sort, column: SortColumn): Sort {
	if (current.column !== column) return { column, direction: FIRST_DIRECTION[column] };
	return { column, direction: current.direction === 'asc' ? 'desc' : 'asc' };
}

export function loadSort(): Sort {
	if (!browser) return DEFAULT_SORT;
	try {
		const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Sort> | null;
		if (
			stored?.column &&
			stored.column in FIRST_DIRECTION &&
			(stored.direction === 'asc' || stored.direction === 'desc')
		) {
			return { column: stored.column, direction: stored.direction };
		}
	} catch {
		// Blocked storage or a broken value: the default.
	}
	return DEFAULT_SORT;
}

export function saveSort(sort: Sort) {
	if (!browser) return;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(sort));
	} catch {
		// Private mode or blocked storage: the sort still applies until the page reloads.
	}
}
