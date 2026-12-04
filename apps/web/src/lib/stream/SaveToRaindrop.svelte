<!--
	@component
	Saving an item to Raindrop.io (SI-531). Call `save(item)`: with "Ask for the collection and
	tags" on (the default), a dialog asks for both; off, the item goes straight to the default
	collection. `save(item, { ask: true })` always asks (Shift+B). The item's `raindropStatus`
	changes as the save goes: saving, then saved or failed.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		HotaruApiError,
		type RaindropChoicesResponse,
		type RaindropConnectionResponse,
		type RaindropSave,
		type StreamItem
	} from '@hotaru/sdk';
	import { Bookmark } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import TagInput from '#lib/components/ui/TagInput.svelte';
	import { collectionOptions, indented } from '#lib/raindrop.ts';
	import { api } from './stream.svelte.ts';

	type Saveable = Pick<StreamItem, 'itemId' | 'title' | 'url' | 'raindropStatus'>;

	type Props = {
		/** A save that failed, or anything else to tell the user outside the dialog. */
		onmessage?: (message: string | null) => void;
	};

	let { onmessage }: Props = $props();

	let open = $state(false);
	let target = $state<Saveable | null>(null);
	let connection = $state<RaindropConnectionResponse | null>(null);
	let choices = $state<RaindropChoicesResponse | null>(null);
	let previous = $state<RaindropSave | null>(null);
	let loading = $state(false);
	let saving = $state(false);
	let problem = $state<string | null>(null);

	let collectionId = $state(-1);
	let tags = $state<string[]>([]);
	let tagField = $state<ReturnType<typeof TagInput>>();

	const options = $derived(choices ? collectionOptions(choices.collections) : []);
	/** The user's Raindrop tags, most used first. */
	const suggestions = $derived(choices?.tags.map((t) => t.name) ?? []);

	const failure = (caught: unknown) =>
		caught instanceof HotaruApiError && caught.detail
			? caught.detail
			: 'Couldn’t reach Hotaru. Check the connection and try again.';

	/**
	 * Saves the item, asking first unless the user turned that off. Returns false when there is
	 * nothing to save (no link), so a shortcut can leave the key alone.
	 */
	export function save(item: Saveable, opts: { ask?: boolean } = {}): boolean {
		if (!item.url) return false;
		void begin(item, opts.ask ?? false);
		return true;
	}

	async function begin(item: Saveable, forceAsk: boolean) {
		target = item;
		problem = null;
		try {
			connection = await api.raindrop();
		} catch (caught) {
			onmessage?.(failure(caught));
			return;
		}
		const quick =
			connection.connected && !connection.askOnSave && !forceAsk && !connection.lastError;
		if (quick) {
			await send(item, { collectionId: connection.defaultCollectionId });
			return;
		}
		open = true;
		if (!connection.connected) return;
		loading = true;
		collectionId = connection.defaultCollectionId ?? -1;
		tags = [];
		previous = null;
		try {
			const [loaded, existing] = await Promise.all([
				api.raindropChoices(),
				item.raindropStatus ? api.raindropSave(item.itemId) : Promise.resolve({ save: null })
			]);
			if (target !== item) return;
			choices = loaded;
			previous = existing.save;
			if (previous) {
				collectionId = previous.collectionId ?? collectionId;
				tags = [...previous.tags];
				if (previous.status === 'failed') problem = previous.error;
			}
		} catch (caught) {
			if (target === item) problem = failure(caught);
		} finally {
			if (target === item) loading = false;
		}
	}

	async function send(item: Saveable, input: { collectionId?: number; tags?: string[] }) {
		const before = item.raindropStatus;
		item.raindropStatus = 'saving';
		saving = true;
		try {
			const { save } = await api.saveToRaindrop(item.itemId, input);
			item.raindropStatus = save?.status ?? 'saved';
			onmessage?.(null);
			return true;
		} catch (caught) {
			// 502: Raindrop failed and the save is stored as failed. Anything else changed nothing.
			const stored = caught instanceof HotaruApiError && caught.status === 502;
			item.raindropStatus = stored ? 'failed' : before;
			const message = failure(caught);
			if (open) problem = message;
			else onmessage?.(`Couldn’t save “${item.title}” to Raindrop. ${message}`);
			return false;
		} finally {
			saving = false;
		}
	}

	async function confirm(event?: SubmitEvent) {
		event?.preventDefault();
		if (!target || saving || loading) return;
		tagField?.commit();
		problem = null;
		if (await send(target, { collectionId, tags })) open = false;
	}

	const title = $derived(previous?.status === 'saved' ? 'Saved to Raindrop' : 'Save to Raindrop');
</script>

<Dialog bind:open {title} onclose={() => (target = null)}>
	{#if connection && !connection.connected}
		<p>Connect your Raindrop account first. It takes a test token from Raindrop’s settings.</p>
	{:else}
		<form id="raindrop-save" class="form" onsubmit={confirm}>
			<p class="item">{target?.title}</p>
			<label>
				Collection
				<select bind:value={collectionId} disabled={loading || !choices}>
					{#if !choices}
						<option value={collectionId}>{loading ? 'Loading…' : 'Default collection'}</option>
					{/if}
					{#each options as option (option.id)}
						<option value={option.id}>{indented(option)}</option>
					{/each}
				</select>
			</label>
			<TagInput
				bind:this={tagField}
				bind:tags
				{suggestions}
				label="Tags"
				id="raindrop-tags"
				maxTags={30}
				maxLength={100}
				openOnFocus
				hint="Enter in the empty field saves."
			/>
			{#if previous?.status === 'saved'}
				<p class="note">Saving again updates the bookmark’s collection and tags.</p>
			{/if}
			{#if problem}<p class="problem" role="alert">{problem}</p>{/if}
		</form>
	{/if}
	{#snippet actions()}
		<Button onclick={() => (open = false)}>Cancel</Button>
		{#if connection && !connection.connected}
			<Button variant="primary" href={resolve('/(app)/settings/raindrop')}>Connect Raindrop</Button>
		{:else}
			<Button variant="primary" type="submit" form="raindrop-save" loading={saving}>
				{#snippet icon()}<Bookmark />{/snippet}
				{previous?.status === 'saved'
					? 'Update'
					: previous?.status === 'failed'
						? 'Try again'
						: 'Save'}
			</Button>
		{/if}
	{/snippet}
</Dialog>

<style>
	.form {
		display: grid;
		gap: var(--space-4);
	}

	.item {
		color: var(--ink);
		font-weight: var(--weight-medium);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.note {
		font-size: var(--text-sm);
		color: var(--ink-3);
	}

	.problem {
		color: var(--ember);
	}
</style>
