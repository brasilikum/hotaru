import type { RaindropChoicesResponse } from '@hotaru/sdk';

type Collection = RaindropChoicesResponse['collections'][number];

/** A collection for a <select>: nested ones under their parent, indented by depth. */
export interface CollectionOption {
	id: number;
	title: string;
	depth: number;
}

/**
 * Raindrop's collections in tree order: Unsorted first, then each root collection followed by
 * its nested ones, alphabetical within a level. Collections whose parent is missing go to the root.
 */
export function collectionOptions(collections: Collection[]): CollectionOption[] {
	const ids = new Set(collections.map((c) => c.id));
	const children = new Map<number | null, Collection[]>();
	for (const c of collections) {
		const parent = c.parentId !== null && ids.has(c.parentId) ? c.parentId : null;
		children.set(parent, [...(children.get(parent) ?? []), c]);
	}
	const out: CollectionOption[] = [];
	const seen = new Set<number>();
	const walk = (parent: number | null, depth: number) => {
		const level = [...(children.get(parent) ?? [])].sort((a, b) =>
			a.id < 0 || b.id < 0 ? a.id - b.id : a.title.localeCompare(b.title)
		);
		for (const c of level) {
			if (seen.has(c.id)) continue;
			seen.add(c.id);
			out.push({ id: c.id, title: c.title, depth });
			walk(c.id, depth + 1);
		}
	};
	walk(null, 0);
	return out;
}

/** The option's label, indented with non-breaking spaces (a <select> ignores padding). */
export const indented = (option: CollectionOption) =>
	`${'   '.repeat(option.depth)}${option.title}`;
