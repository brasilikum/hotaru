import { getItem, runtime } from '@hotaru/core';
import type { ItemResponse } from '@hotaru/sdk';
import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/**
 * An item opened directly (a new tab, a shared link): the reader as its own page.
 * No side effects here: hovering a card preloads this load, so marking the item read here would
 * mark every card under the pointer. The page marks it read once it is shown (+page.svelte).
 */
export const load: PageServerLoad = ({ params, locals }) => {
	const item = getItem(runtime().db, locals.user!.id, params.id);
	if (!item) error(404, 'That item isn’t in your stream.');
	return { item: JSON.parse(JSON.stringify(item)) as ItemResponse };
};
