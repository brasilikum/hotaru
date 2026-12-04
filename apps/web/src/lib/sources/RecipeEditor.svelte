<!--
	@component
	A web page's recipe (SI-556), by hand: list posts with CSS selectors, or watch the page for
	changes. Used when following a page and when fixing the recipe of one followed already.
-->
<script lang="ts">
	import type { WebRecipe } from '@hotaru/sdk';
	import { emptyDraft, type RecipeDraft } from './recipe.ts';

	type Props = {
		/** The recipe being edited. */
		draft?: RecipeDraft;
	};

	let { draft = $bindable(emptyDraft()) }: Props = $props();

	type Field = keyof NonNullable<WebRecipe['fields']>;
	const MAIN: Array<{ field: Field; label: string; placeholder: string }> = [
		{ field: 'title', label: 'Title', placeholder: 'h2 (default: the heading)' },
		{ field: 'url', label: 'Link', placeholder: 'h2 a@href (default: first link)' },
		{ field: 'date', label: 'Date', placeholder: 'time@datetime (default)' }
	];
	const MORE: Array<{ field: Field; label: string; placeholder: string }> = [
		{ field: 'summary', label: 'Summary', placeholder: '.teaser' },
		{ field: 'image', label: 'Image', placeholder: 'img@src' },
		{ field: 'author', label: 'Author', placeholder: '.byline' }
	];

	const id = $props.id();
</script>

<fieldset class="recipe">
	<legend>Recipe <span class="optional">(CSS selectors)</span></legend>
	<div class="modes" role="radiogroup" aria-label="How to read the page">
		<label>
			<input type="radio" name="{id}-mode" value="list" bind:group={draft.mode} />
			A list of posts
		</label>
		<label>
			<input type="radio" name="{id}-mode" value="page" bind:group={draft.mode} />
			Watch the page for changes
		</label>
	</div>

	{#if draft.mode === 'list'}
		<p class="hint">
			<strong>Posts</strong> selects each post on the page; the rest are selectors inside a post.
			End one with <code>@attribute</code> to read an attribute, such as
			<code>time@datetime</code>. A title or a link is needed.
		</p>
		<div class="grid">
			<label class="wide">
				Posts
				<input
					bind:value={draft.item}
					autocapitalize="off"
					spellcheck="false"
					placeholder="article.post"
				/>
			</label>
			{#each MAIN as f (f.field)}
				<label>
					{f.label}
					<input
						bind:value={draft.fields[f.field]}
						autocapitalize="off"
						spellcheck="false"
						placeholder={f.placeholder}
					/>
				</label>
			{/each}
		</div>
		<details>
			<summary>More fields</summary>
			<div class="grid">
				{#each MORE as f (f.field)}
					<label>
						{f.label}
						<input
							bind:value={draft.fields[f.field]}
							autocapitalize="off"
							spellcheck="false"
							placeholder={f.placeholder}
						/>
					</label>
				{/each}
			</div>
		</details>
	{:else}
		<p class="hint">
			For a page without a list of posts, such as a changelog or a price list. Each change becomes
			an item with what was added and removed.
		</p>
		<label>
			Part to watch <span class="optional">(optional)</span>
			<input
				bind:value={draft.content}
				autocapitalize="off"
				spellcheck="false"
				placeholder="#changelog (default: the main text)"
			/>
		</label>
	{/if}
</fieldset>

<style>
	.recipe {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}

	legend {
		padding: 0;
		margin-bottom: var(--space-1);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--ink-2);
	}

	.modes {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-4);
		font-size: var(--text-sm);
	}

	.modes label {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		color: var(--ink);
		font-weight: var(--weight-regular);
	}

	.grid {
		display: grid;
		align-items: start;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: var(--space-4);
	}

	.grid .wide {
		grid-column: 1 / -1;
	}

	details .grid {
		margin-top: var(--space-3);
	}

	summary {
		cursor: pointer;
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.hint,
	.optional {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.hint strong {
		color: var(--ink-2);
		font-weight: var(--weight-medium);
	}

	.optional {
		font-weight: var(--weight-regular);
	}

	@media (max-width: 719px) {
		.grid {
			grid-template-columns: 1fr;
		}
	}
</style>
