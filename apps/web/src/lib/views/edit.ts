// Editing a pinned view by hand (docs/views.md): which blocks the form can change, and the form's
// values back into a spec the server checks. Empty fields mean "not set".
import type { ViewBlock, ViewSpec } from '@hotaru/sdk';

/** A card list that finds its items (not one the agent picked by ID), or a keyword cloud. */
export function editable(block: ViewBlock): boolean {
	return (block.type === 'card_list' && !block.item_ids) || block.type === 'keyword_cloud';
}

/** A copy of the spec for the form: its own title, and the defaults the form shows filled in. */
export function draftOf(spec: ViewSpec, title: string): ViewSpec {
	const draft = structuredClone(spec);
	draft.title = title;
	for (const block of draft.blocks)
		if (block.type === 'card_list' && !block.item_ids) {
			block.sort ??= 'foryou';
			block.limit ??= 10;
		}
	return draft;
}

const unset = (value: unknown) =>
	value === undefined ||
	value === null ||
	value === false ||
	(typeof value === 'string' && !value.trim()) ||
	(typeof value === 'number' && Number.isNaN(value));

/**
 * The form's values as a spec: text trimmed, empty fields and an unticked "unread only" left out.
 * The server checks the rest, such as a bound over 100.
 */
export function specOf(draft: ViewSpec): ViewSpec {
	return {
		title: draft.title.trim(),
		blocks: draft.blocks.map(
			(block) =>
				Object.fromEntries(
					Object.entries(block)
						.filter(([, value]) => !unset(value))
						.map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value])
				) as ViewBlock
		)
	};
}

/** The block in words, for the form: "Cards 1", "A table". */
export function blockLabel(block: ViewBlock, index: number): string {
	const names: Record<ViewBlock['type'], string> = {
		card_list: 'Cards',
		story: 'Story',
		comparison: 'Comparison',
		table: 'Table',
		chart: 'Chart',
		keyword_cloud: 'Keyword cloud'
	};
	return `${index + 1}. ${block.title ?? names[block.type]}`;
}
