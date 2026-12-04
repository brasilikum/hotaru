<!--
	@component
	The recipe of a web page the user follows (SI-556), in its editor on the Sources page: shows
	why it broke, and lets the user make a new one with AI, fix it by hand, preview and save it.
	Saving fetches the page with the new recipe right away. The recipe is the user's own: saving
	it never changes the page for others who follow it (SI-572).
-->
<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { Eye, Save, Sparkles } from '@lucide/svelte';
	import type { SourcePreviewResponse, Subscription } from '@hotaru/sdk';
	import { aiOff } from '#lib/ai.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage } from '#lib/submit.svelte.ts';
	import RecipeEditor from './RecipeEditor.svelte';
	import RecipePreview from './RecipePreview.svelte';
	import { draftOf, recipeOf, recipeProblem } from './recipe.ts';
	import { fetchedAddress } from './types.ts';

	type Props = {
		subscription: Pick<Subscription, 'id' | 'url' | 'recipe' | 'recipeBroken'>;
	};
	let { subscription }: Props = $props();
	// The page itself, without the fragment that stands for the recipe.
	const page = $derived(fetchedAddress({ type: 'web', url: subscription.url })!);

	// The editor opens fresh for each source; later changes to the row don't reset what's typed.
	// svelte-ignore state_referenced_locally
	let draft = $state(draftOf(subscription.recipe));
	let busy = $state<'suggest' | 'preview' | 'save' | null>(null);
	let message = $state('');
	let status = $state('');
	let preview = $state<SourcePreviewResponse | null>(null);

	async function run(kind: 'suggest' | 'preview' | 'save', task: () => Promise<void>) {
		if (busy) return;
		message = '';
		status = '';
		if (kind !== 'suggest') {
			message = recipeProblem(draft);
			if (message) return;
		}
		busy = kind;
		try {
			await task();
		} catch (e) {
			message = apiMessage(e, 'That didn’t work. Try again.');
		} finally {
			busy = null;
		}
	}

	const suggest = () =>
		run('suggest', async () => {
			const result = await api.suggestRecipe(page);
			draft = draftOf(result.recipe);
			preview = result.preview;
			status = result.note ?? 'A new recipe. Preview it, then save it to use it.';
		});

	const showPreview = () =>
		run('preview', async () => {
			preview = await api.previewSource({ url: page, recipe: recipeOf(draft) });
		});

	const save = () =>
		run('save', async () => {
			const { refresh } = await api.setRecipe(subscription.id, recipeOf(draft));
			preview = null;
			if (refresh.outcome === 'failed')
				message = refresh.error?.message ?? 'The recipe finds nothing.';
			else
				status = refresh.newItems
					? `Saved. ${refresh.newItems === 1 ? '1 new item' : `${refresh.newItems} new items`}.`
					: 'Saved. The recipe works.';
			await invalidateAll();
		});
</script>

<section class="recipe-section" aria-label="Recipe">
	{#if subscription.recipeBroken}
		<p class="broken" role="alert">
			<strong>The recipe is broken.</strong>
			{subscription.recipeBroken} Make a new recipe, or fix it below.
		</p>
	{/if}
	<RecipeEditor bind:draft />
	{#if message}<p role="alert">{message}</p>{/if}
	{#if status}<p role="status" class="status">{status}</p>{/if}
	{#if preview}<RecipePreview {preview} watched={draft.mode === 'page'} />{/if}
	<div class="actions">
		<!-- Without the right to use AI (SI-578), the recipe can still be edited by hand. -->
		{#if !aiOff()}
			<Button
				type="button"
				variant="ghost"
				size="sm"
				loading={busy === 'suggest'}
				onclick={suggest}
			>
				{#snippet icon()}<Sparkles />{/snippet}
				Make a new recipe
			</Button>
		{/if}
		<Button
			type="button"
			variant="ghost"
			size="sm"
			loading={busy === 'preview'}
			onclick={showPreview}
		>
			{#snippet icon()}<Eye />{/snippet}
			Preview
		</Button>
		<Button type="button" variant="secondary" size="sm" loading={busy === 'save'} onclick={save}>
			{#snippet icon()}<Save />{/snippet}
			Save recipe
		</Button>
	</div>
</section>

<style>
	.recipe-section {
		display: grid;
		gap: var(--space-3);
		padding: var(--space-3) 0;
		border-top: 1px solid var(--line);
		border-bottom: 1px solid var(--line);
	}

	.broken {
		margin: 0;
		color: var(--ember);
		font-size: var(--text-sm);
	}

	.broken strong {
		font-weight: var(--weight-medium);
	}

	.status {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.status {
		color: var(--ink-2);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--space-2);
	}
</style>
