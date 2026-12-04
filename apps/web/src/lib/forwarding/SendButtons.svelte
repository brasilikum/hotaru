<!--
	@component
	Send to Readwise Reader and MyMind (SI-562), in the reader's toolbar: one button per connected
	service, showing whether the item went there (on its way, sent, failed). A click sends it now,
	whatever the routing says, or tries a failed send again. The item's status changes as it goes.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { HotaruApiError, type StreamItem } from '@hotaru/sdk';
	import { BookOpen, Brain } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { sendLabel, type ForwardKind } from './labels.ts';

	type Sendable = Pick<StreamItem, 'itemId' | 'url' | 'readwiseStatus' | 'mymindStatus'>;

	let { item }: { item: Sendable } = $props();

	const connected = $derived(
		(page.data.forwardTo as Record<ForwardKind, boolean> | undefined) ?? {
			readwise: false,
			mymind: false
		}
	);
	const kinds = $derived((['readwise', 'mymind'] as const).filter((kind) => connected[kind]));

	/** Sends this button started and that haven't answered yet. A queued item can be sent now. */
	let sending = $state<Partial<Record<ForwardKind, boolean>>>({});

	/** Why the last send of this item failed, per service, until the reader moves on. */
	let errors = $state<Partial<Record<ForwardKind, string>>>({});
	$effect(() => {
		void item.itemId;
		errors = {};
		sending = {};
	});

	const statusOf = (kind: ForwardKind) =>
		kind === 'readwise' ? item.readwiseStatus : item.mymindStatus;
	const setStatus = (kind: ForwardKind, status: Sendable['readwiseStatus']) => {
		if (kind === 'readwise') item.readwiseStatus = status;
		else item.mymindStatus = status;
	};

	async function send(kind: ForwardKind) {
		const target = item;
		const before = statusOf(kind);
		if (sending[kind]) return;
		sending[kind] = true;
		setStatus(kind, 'saving');
		try {
			const { save } =
				kind === 'readwise'
					? await api.sendToReadwise(target.itemId)
					: await api.sendToMymind(target.itemId);
			if (target === item) setStatus(kind, save?.status ?? 'saved');
			delete errors[kind];
		} catch (caught) {
			// 502: the service failed and the send is stored as failed. Anything else changed nothing.
			const stored = caught instanceof HotaruApiError && caught.status === 502;
			if (target !== item) return;
			setStatus(kind, stored ? 'failed' : before);
			errors[kind] =
				caught instanceof HotaruApiError && caught.detail
					? caught.detail
					: 'Couldn’t reach Hotaru.';
		} finally {
			sending[kind] = false;
		}
	}
</script>

{#if item.url}
	{#each kinds as kind (kind)}
		{@const status = statusOf(kind)}
		{@const label = sendLabel(kind, status, errors[kind])}
		<Button
			variant="ghost"
			size="sm"
			onclick={() => send(kind)}
			aria-label={label}
			title={label}
			class={['send', kind, status ?? '']}
		>
			{#snippet icon()}{#if kind === 'readwise'}<BookOpen />{:else}<Brain />{/if}{/snippet}
		</Button>
	{/each}
{/if}
