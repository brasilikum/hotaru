import type { WebRecipe } from '@hotaru/sdk';

/** A recipe as the form edits it: every field a string, the ones the mode doesn't use kept. */
export type RecipeDraft = {
	mode: 'list' | 'page';
	item: string;
	content: string;
	fields: Record<keyof NonNullable<WebRecipe['fields']>, string>;
};

export const emptyDraft = (): RecipeDraft => ({
	mode: 'list',
	item: '',
	content: '',
	fields: { title: '', url: '', date: '', summary: '', image: '', author: '' }
});

/** A recipe from the server, for the form. */
export function draftOf(recipe: WebRecipe | null | undefined): RecipeDraft {
	const draft = emptyDraft();
	if (!recipe) return draft;
	draft.mode = recipe.mode;
	draft.item = recipe.item ?? '';
	draft.content = recipe.content ?? '';
	for (const key of Object.keys(draft.fields) as Array<keyof RecipeDraft['fields']>)
		draft.fields[key] = recipe.fields?.[key] ?? '';
	return draft;
}

/** The form's recipe to send: trimmed, empty fields left out. */
export function recipeOf(draft: RecipeDraft): WebRecipe {
	if (draft.mode === 'page') {
		const content = draft.content.trim();
		return content ? { mode: 'page', content } : { mode: 'page' };
	}
	return {
		mode: 'list',
		item: draft.item.trim(),
		fields: Object.fromEntries(
			Object.entries(draft.fields)
				.map(([key, value]) => [key, value.trim()])
				.filter(([, value]) => value)
		)
	};
}

/** What's missing before the recipe can be tried, or an empty string. */
export function recipeProblem(draft: RecipeDraft): string {
	return draft.mode === 'list' && !draft.item.trim()
		? 'Enter the selector of a post on the page, or make a recipe with AI.'
		: '';
}
