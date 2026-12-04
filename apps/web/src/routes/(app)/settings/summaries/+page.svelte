<script lang="ts">
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import { resolve } from '$app/paths';
	import type { SummaryLanguage } from '@hotaru/sdk';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const save = new Submission();

	const defaultName = $derived(
		data.languages.find((language) => language.code === data.defaultLanguage)?.name
	);
</script>

<svelte:head>
	<title>Summaries · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Summaries</h1>
		<p class="lede">
			Every item the gate lets through gets a short AI summary on its card, and a few key points in
			the reader. Videos are summarized from their transcript. Items with almost no text, and videos
			without a transcript, keep their excerpt.
		</p>
	</header>

	{#if aiOff()}<AiOff lead="AI summaries are off." />{/if}

	<form
		class="settings"
		onsubmit={save.handle(async (fields) => {
			await api.setSummarySettings({ language: fields.get('language') as SummaryLanguage });
			return true;
		})}
	>
		<Card>
			<h2>Language</h2>
			<label>
				Write summaries in
				<select name="language" aria-invalid={save.message ? 'true' : undefined}>
					{#each data.languages as language (language.code)}
						<option value={language.code} selected={language.code === data.settings.language}>
							{language.name}
						</option>
					{/each}
				</select>
			</label>
			<p class="note">
				Titles and the items themselves stay in their own language; the reader says which one a
				summary was written from. The default is {defaultName}. A new language applies to new items.
				Until then, items show the summary they have. Run an item again under
				<a href={resolve('/(app)/settings/executions')}>Executions</a> to summarize it anew.
			</p>
		</Card>

		<div class="actions">
			<Button variant="primary" disabled={save.pending}>Save</Button>
			{#if save.message}<p role="alert" class="error">{save.message}</p>{/if}
			{#if save.saved}<p role="status" class="note">Saved.</p>{/if}
		</div>
	</form>

	<p class="note">
		Summaries are a paid stage, written by GPT-6 Luna. What a summary costs on average is under
		<a href={resolve('/(app)/settings/costs')}>Costs</a>, as Summarize’s cost per item. The stage is
		skipped while you’re over your monthly budget, and those items keep their excerpt.
	</p>
</main>

<style>
	.settings {
		display: grid;
		gap: var(--space-4);
	}

	.note {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.error {
		color: var(--ember);
	}

	label {
		display: grid;
		gap: var(--space-2);
		max-width: 36rem;
	}

	select {
		max-width: 20rem;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-4);
		align-items: center;
	}

	h2 {
		margin-bottom: var(--space-3);
	}
</style>
