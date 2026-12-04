<!--
	@component
	Adding one link by hand (SI-557): its page becomes an item in the stream and goes through
	the pipeline like any other. Added links are a source of their own, "Added links".
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { invalidateAll } from '$app/navigation';
	import { Plus } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage } from '#lib/submit.svelte.ts';

	let address = $state('');
	let busy = $state(false);
	let message = $state('');
	let added = $state<{ itemId: string; title: string; created: boolean } | null>(null);

	async function add(event: SubmitEvent) {
		event.preventDefault();
		if (busy) return;
		message = '';
		added = null;
		if (!address.trim()) {
			message = 'Enter the link’s address.';
			return;
		}
		busy = true;
		try {
			added = await api.addLink(address.trim());
			address = '';
			await invalidateAll();
		} catch (e) {
			message = apiMessage(e, 'Couldn’t add that link. Try again.');
		} finally {
			busy = false;
		}
	}

	const id = $props.id();
</script>

<form class="add" onsubmit={add}>
	<label class="address">
		Link
		<input
			bind:value={address}
			inputmode="url"
			autocomplete="url"
			autocapitalize="off"
			spellcheck="false"
			placeholder="https://example.com/an-article"
			required
			aria-invalid={message ? 'true' : undefined}
			aria-describedby={message ? `${id}-error` : `${id}-hint`}
		/>
	</label>
	<Button variant="primary" loading={busy}>
		{#snippet icon()}<Plus />{/snippet}
		Add to stream
	</Button>
</form>

{#if message}
	<p role="alert" id="{id}-error">{message}</p>
{:else}
	<p class="hint" id="{id}-hint">
		One page, once: Hotaru reads it, and it gets a summary and scores like everything else. It
		always shows, whatever the AI gate thinks.
	</p>
{/if}

{#if added}
	<p role="status" class="done">
		{added.created ? 'Added' : 'You added'} <strong>{added.title}</strong>{added.created
			? ' to your stream.'
			: ' before.'}
		<a href={resolve('/(app)/items/[id]', { id: added.itemId })}>Open it</a>
	</p>
{/if}

<style>
	.add {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: var(--space-3);
		align-items: end;
	}

	.hint {
		color: var(--ink-3);
		font-size: var(--text-sm);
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

	@media (max-width: 719px) {
		.add {
			grid-template-columns: 1fr;
		}
	}
</style>
