<!--
	@component
	Following a GitHub repository's releases (SI-557): `owner/repo` or its address, with an
	optional name and tags. Only the latest release keeps a card in the stream.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { invalidateAll } from '$app/navigation';
	import { Plus } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import TagInput from '#lib/components/ui/TagInput.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage } from '#lib/submit.svelte.ts';
	import { MAX_TAG_LENGTH, MAX_TAGS } from '#lib/tags.ts';

	type Props = {
		tags: string[];
		onfollowed?: (subscriptionId: string) => void;
	};

	let { tags, onfollowed }: Props = $props();

	let repo = $state('');
	let name = $state('');
	let chosenTags = $state<string[]>([]);
	let busy = $state(false);
	let message = $state('');
	let followed = $state<{ title: string; created: boolean; newItems: number | null } | null>(null);

	async function follow(event: SubmitEvent) {
		event.preventDefault();
		if (busy) return;
		message = '';
		followed = null;
		if (!repo.trim()) {
			message = 'Enter a repository, such as sveltejs/kit.';
			return;
		}
		busy = true;
		try {
			const result = await api.subscribe({
				url: repo.trim(),
				type: 'github',
				title: name.trim(),
				tags: chosenTags
			});
			followed = {
				title: result.subscription.title,
				created: result.created,
				newItems: result.refresh?.newItems ?? null
			};
			repo = '';
			name = '';
			chosenTags = [];
			await invalidateAll();
			onfollowed?.(result.subscription.id);
		} catch (e) {
			message = apiMessage(e, 'Couldn’t follow that repository. Try again.');
		} finally {
			busy = false;
		}
	}

	const id = $props.id();
</script>

<form class="add" onsubmit={follow}>
	<div class="fields">
		<label>
			Repository
			<input
				bind:value={repo}
				autocapitalize="off"
				autocomplete="off"
				spellcheck="false"
				placeholder="sveltejs/kit or github.com/sveltejs/kit"
				required
				aria-invalid={message ? 'true' : undefined}
				aria-describedby={message ? `${id}-error` : `${id}-hint`}
			/>
		</label>
		<label>
			Name <span class="optional">(optional)</span>
			<input bind:value={name} maxlength="300" placeholder="owner/repo" />
		</label>
	</div>
	<TagInput
		label="Tags"
		name="tags"
		bind:tags={chosenTags}
		suggestions={tags}
		maxTags={MAX_TAGS}
		maxLength={MAX_TAG_LENGTH}
	/>

	{#if message}
		<p role="alert" id="{id}-error">{message}</p>
	{:else}
		<p class="hint" id="{id}-hint">
			Each new release replaces the last one in your stream, with its notes summarized. Pre-releases
			and drafts are skipped.
		</p>
	{/if}

	{#if followed}
		<p role="status" class="done">
			{#if followed.created}
				Following the releases of <strong>{followed.title}</strong>{followed.newItems
					? ', its latest release is in your stream'
					: ''}.
			{:else}
				You already follow <strong>{followed.title}</strong>.
			{/if}
			<a href={resolve('/(app)')}>Open the stream</a>
		</p>
	{/if}

	<div class="actions">
		<Button variant="primary" loading={busy}>
			{#snippet icon()}<Plus />{/snippet}
			Follow releases
		</Button>
	</div>
</form>

<style>
	.add {
		display: grid;
		gap: var(--space-4);
	}

	.fields {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-4);
	}

	.hint,
	.optional {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.optional {
		font-weight: var(--weight-regular);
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
	}

	@media (max-width: 719px) {
		.fields {
			grid-template-columns: 1fr;
		}

		.actions :global(.button) {
			width: 100%;
		}
	}
</style>
