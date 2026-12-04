<!--
	@component
	Following a web page without a feed (SI-556). **Make a recipe** asks an AI model once for the
	CSS selectors that find the page's posts; the recipe can be edited and previewed before
	following, and fetches then use it without AI. A page without posts is watched for changes.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { invalidateAll } from '$app/navigation';
	import { Eye, Plus, Sparkles } from '@lucide/svelte';
	import type { SourcePreviewResponse } from '@hotaru/sdk';
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import TagInput from '#lib/components/ui/TagInput.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage } from '#lib/submit.svelte.ts';
	import { MAX_TAG_LENGTH, MAX_TAGS } from '#lib/tags.ts';
	import RecipeEditor from './RecipeEditor.svelte';
	import RecipePreview from './RecipePreview.svelte';
	import { draftOf, emptyDraft, recipeOf, recipeProblem } from './recipe.ts';
	import { fetchedAddress } from './types.ts';

	type Props = {
		tags: string[];
		/** The page's address; Find feeds hands it over when a site has no feed. */
		address?: string;
		onfollowed?: (subscriptionId: string) => void;
	};

	let { tags, address = $bindable(''), onfollowed }: Props = $props();

	let draft = $state(emptyDraft());
	/** The recipe form shows once a recipe was made, or when the user writes one. */
	let editing = $state(false);
	/** An AI model made a recipe already: the button makes another. */
	let suggested = $state(false);
	let name = $state('');
	let chosenTags = $state<string[]>([]);
	let busy = $state<'suggest' | 'preview' | 'follow' | null>(null);
	let message = $state('');
	let note = $state('');
	let preview = $state<SourcePreviewResponse | null>(null);
	let followed = $state<{ title: string; created: boolean; newItems: number | null } | null>(null);

	function start(): boolean {
		message = '';
		followed = null;
		if (!address.trim()) message = 'Enter the page’s address.';
		return !message;
	}

	async function suggest() {
		if (busy || !start()) return;
		busy = 'suggest';
		note = '';
		try {
			const result = await api.suggestRecipe(address.trim());
			draft = draftOf(result.recipe);
			preview = result.preview;
			note = result.note ?? '';
			// The page's address after redirects: the one a follow keeps.
			address = fetchedAddress({ type: 'web', url: result.preview.url })!;
			editing = true;
			suggested = true;
		} catch (e) {
			message = apiMessage(e, 'Couldn’t make a recipe for that page. Try again.');
		} finally {
			busy = null;
		}
	}

	async function showPreview() {
		if (busy || !start()) return;
		message = recipeProblem(draft);
		if (message) return;
		busy = 'preview';
		try {
			preview = await api.previewSource({ url: address.trim(), recipe: recipeOf(draft) });
		} catch (e) {
			preview = null;
			message = apiMessage(e, 'Couldn’t read that page. Try again.');
		} finally {
			busy = null;
		}
	}

	async function follow(event: SubmitEvent) {
		event.preventDefault();
		if (busy || !start()) return;
		message = editing ? recipeProblem(draft) : 'Make a recipe first, or write one yourself.';
		if (message) return;
		busy = 'follow';
		try {
			const result = await api.subscribe({
				url: address.trim(),
				recipe: recipeOf(draft),
				title: name.trim(),
				tags: chosenTags
			});
			followed = {
				title: result.subscription.title,
				created: result.created,
				newItems: result.refresh?.newItems ?? null
			};
			preview = null;
			note = '';
			await invalidateAll();
			onfollowed?.(result.subscription.id);
		} catch (e) {
			message = apiMessage(e, 'Couldn’t follow that page. Try again.');
		} finally {
			busy = null;
		}
	}

	const id = $props.id();
	const watched = $derived(draft.mode === 'page');
</script>

<form class="add" onsubmit={follow}>
	<div class="find">
		<label class="address">
			Page address
			<input
				bind:value={address}
				inputmode="url"
				autocapitalize="off"
				spellcheck="false"
				placeholder="example.com/news"
				required
				aria-describedby="{id}-hint"
			/>
		</label>
		{#if !aiOff()}
			<Button
				type="button"
				variant={editing ? 'secondary' : 'primary'}
				loading={busy === 'suggest'}
				onclick={suggest}
			>
				{#snippet icon()}<Sparkles />{/snippet}
				{suggested ? 'Make a new recipe' : 'Make a recipe'}
			</Button>
		{/if}
	</div>
	{#if aiOff()}
		<AiOff lead="Making a recipe with AI is off. You can still write one yourself." />
	{/if}
	<p class="hint" id="{id}-hint">
		For a site without a feed, such as a blog’s index or a news page. An AI model finds where the
		page lists its posts, once, for a fraction of a cent; checking the page later costs nothing.
		{#if !editing}
			<button type="button" class="link" onclick={() => (editing = true)}
				>Write the recipe yourself</button
			>
		{/if}
	</p>

	{#if note}<p class="note">{note}</p>{/if}

	{#if editing}
		<RecipeEditor bind:draft />
	{/if}

	{#if message}<p role="alert">{message}</p>{/if}

	{#if preview}
		<RecipePreview {preview} {watched} />
	{/if}

	{#if editing}
		<div class="grid">
			<label>
				Name <span class="optional">(optional)</span>
				<input
					bind:value={name}
					maxlength="300"
					placeholder={preview?.title ?? 'The page’s title'}
				/>
			</label>
			<TagInput
				label="Tags"
				name="tags"
				bind:tags={chosenTags}
				suggestions={tags}
				maxTags={MAX_TAGS}
				maxLength={MAX_TAG_LENGTH}
			/>
		</div>
	{/if}

	{#if followed}
		<p role="status" class="done">
			{#if followed.created}
				Following <strong>{followed.title}</strong>{followed.newItems
					? `, ${followed.newItems} items added to your stream`
					: watched
						? '. Changes to the page will show up in your stream'
						: ''}.
			{:else}
				You already follow <strong>{followed.title}</strong>.
			{/if}
			<a href={resolve('/(app)')}>Open the stream</a>
		</p>
	{/if}

	{#if editing}
		<div class="actions">
			<Button type="button" variant="secondary" loading={busy === 'preview'} onclick={showPreview}>
				{#snippet icon()}<Eye />{/snippet}
				Preview
			</Button>
			<Button variant="primary" loading={busy === 'follow'}>
				{#snippet icon()}<Plus />{/snippet}
				Follow
			</Button>
		</div>
	{/if}
</form>

<style>
	.add {
		display: grid;
		gap: var(--space-4);
	}

	.find {
		display: flex;
		align-items: end;
		gap: var(--space-3);
	}

	.address {
		flex: 1;
		min-width: 0;
	}

	.grid {
		display: grid;
		align-items: start;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-4);
	}

	.hint,
	.optional,
	.note {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.note {
		color: var(--ink-2);
	}

	.optional {
		font-weight: var(--weight-regular);
	}

	.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink-2);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}

	.done {
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.done strong {
		color: var(--ink);
		font-weight: var(--weight-medium);
	}

	.done a {
		margin-left: var(--space-2);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	@media (max-width: 719px) {
		.find {
			flex-direction: column;
			align-items: stretch;
		}

		.grid {
			grid-template-columns: 1fr;
		}

		.actions {
			flex-direction: column-reverse;
		}

		.actions :global(.button) {
			width: 100%;
		}
	}
</style>
