<script lang="ts">
	import { HotaruApiError } from '@hotaru/sdk';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { Pin } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import ViewCanvas from '#lib/views/ViewCanvas.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let pinning = $state(false);
	let problem = $state('');

	/** Pins the view: it opens as a saved view, with today's items each time. */
	async function pin() {
		pinning = true;
		problem = '';
		try {
			const saved = await api.saveView(data.spec);
			await goto(resolve('/(app)/views/[id]', { id: saved.id }));
		} catch (e) {
			problem =
				e instanceof HotaruApiError
					? (e.detail ?? e.message)
					: 'Couldn’t pin it. Check the connection and try again.';
		} finally {
			pinning = false;
		}
	}
</script>

<svelte:head><title>{data.view.title} · Hotaru</title></svelte:head>

<ViewCanvas view={data.view} title={data.view.title}>
	{#snippet note()}
		<p class="note">Shown by the agent. Pin it to keep it under Views.</p>
		{#if problem}<p class="problem" role="alert">{problem}</p>{/if}
	{/snippet}
	{#snippet actions()}
		<Button variant="primary" size="sm" loading={pinning} onclick={pin}>
			{#snippet icon()}<Pin />{/snippet}
			Pin
		</Button>
	{/snippet}
</ViewCanvas>

<style>
	.note,
	.problem {
		margin: var(--space-1) 0 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.problem {
		color: var(--ember);
	}
</style>
