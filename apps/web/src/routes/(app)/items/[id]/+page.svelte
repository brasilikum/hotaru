<script lang="ts">
	import { afterNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { ItemLabel, ItemPatchRequest, VoteReason } from '@hotaru/sdk';
	import { ArrowLeft } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import { Pull } from '#lib/gestures/pull.svelte.ts';
	import PullIndicator from '#lib/gestures/PullIndicator.svelte';
	import Reader from '#lib/stream/Reader.svelte';
	import SaveToRaindrop from '#lib/stream/SaveToRaindrop.svelte';
	import { api, toggledLabels } from '#lib/stream/stream.svelte.ts';
	import { sendToChat } from '#lib/agent/quote.svelte.ts';
	import { usePageShortcuts } from '#lib/shortcuts.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// svelte-ignore state_referenced_locally
	let item = $state(data.item);
	let error = $state<string | null>(null);
	let reader = $state<ReturnType<typeof Reader>>();
	let raindrop = $state<ReturnType<typeof SaveToRaindrop>>();
	/** Without a Raindrop connection there is no save button, and B does nothing. */
	const saveItem = (ask = false) =>
		data.raindropConnected ? (raindrop?.save(item, { ask }) ?? false) : false;

	async function save(patch: ItemPatchRequest, undo: () => void) {
		try {
			await api.updateItem(item.itemId, patch);
			error = null;
		} catch {
			undo();
			error = 'Couldn’t save that change. Try again.';
		}
	}

	function toggleStar() {
		const starred = !item.starredAt;
		item.starredAt = starred ? new Date().toISOString() : null;
		void save({ starred }, () => (item.starredAt = starred ? null : new Date().toISOString()));
	}

	function toggleRead() {
		const read = !item.readAt;
		item.readAt = read ? new Date().toISOString() : null;
		void save({ read }, () => (item.readAt = read ? null : new Date().toISOString()));
	}

	/** The item just voted down: the reader asks why (SI-544). */
	let askingWhy = $state(false);

	function vote(value: 1 | -1) {
		const before = { vote: item.vote, voteReason: item.voteReason };
		const next = item.vote === value ? 0 : value;
		item.vote = next;
		item.voteReason = null;
		askingWhy = next === -1;
		void save({ vote: next }, () => {
			Object.assign(item, before);
			askingWhy = false;
		});
	}

	function setReason(reason: VoteReason | null) {
		askingWhy = false;
		if (item.vote !== -1 || item.voteReason === reason) return;
		const before = item.voteReason;
		item.voteReason = reason;
		void save({ voteReason: reason }, () => (item.voteReason = before));
	}

	/** Toggles one of your labels (SI-545). */
	function toggleLabel(label: ItemLabel) {
		const before = { labels: item.labels, labeledAt: item.labeledAt };
		const labels = toggledLabels(item.labels, label);
		item.labels = labels;
		item.labeledAt = labels.length ? new Date().toISOString() : null;
		void save({ labels }, () => Object.assign(item, before));
	}

	/** Splits the item from its story, or puts it back (SI-540), then shows the story as it is now. */
	async function split() {
		const storySplit = !item.storySplit;
		let saved = true;
		await save({ storySplit }, () => (saved = false));
		if (!saved) return;
		try {
			const fresh = await api.item(item.itemId);
			item.storySplit = fresh.storySplit;
			item.alsoCoveredBy = fresh.alsoCoveredBy;
			item.storySize = fresh.storySize;
		} catch {
			item.storySplit = storySplit;
		}
	}

	// Opening an item reads it, whatever the scroll setting says. Done here, not in the load,
	// which also runs when a link to this page is only hovered (preloading).
	// It counts as opened (SI-555) even when it was read already, say scrolled past.
	onMount(() => {
		const wasRead = item.readAt;
		item.readAt ??= new Date().toISOString();
		void save({ opened: true }, () => (item.readAt = wasRead));
	});

	/** Opened from another page of the app (the search): Close goes back there. */
	let cameFromApp = false;
	afterNavigate(({ from }) => {
		cameFromApp = Boolean(from?.url && from.url.origin === location.origin);
	});

	const close = () => (cameFromApp ? history.back() : goto(resolve('/(app)')));

	// Pull to return: at the top of the article, a pull goes back, as Escape does.
	const pull = new Pull({ onpull: close });
	$effect(() => pull.listen(window));

	usePageShortcuts(() => [
		{ key: 's', label: 'Star', run: toggleStar },
		{ key: 'm', label: 'Mark as read or unread', run: toggleRead },
		{ key: '+', label: 'More of this', run: () => vote(1) },
		{ key: '-', label: 'Less of this', run: () => vote(-1) },
		{ key: 'b', label: 'Save to Raindrop', run: () => saveItem() },
		{ key: 'c', label: 'Send to the agent chat', run: () => sendToChat(item) },
		{
			key: 'B',
			label: 'Save to Raindrop, choosing collection and tags',
			run: () => saveItem(true)
		},
		{ key: 'f', label: 'Load the full article', run: () => reader?.loadFullArticle() ?? false },
		{
			key: 'v',
			label: 'Open the original',
			run: () => {
				if (item.url) window.open(item.url, '_blank', 'noopener,noreferrer');
			}
		},
		{ key: 'Escape', label: 'Back', run: () => void close() }
	]);
</script>

<svelte:head>
	<title>{item.title} · Hotaru</title>
</svelte:head>

<main>
	{#if error}<p role="alert">{error}</p>{/if}
	<Reader
		bind:this={reader}
		preview={item}
		{item}
		onclose={close}
		onstar={toggleStar}
		onsplit={split}
		onlabel={toggleLabel}
		ontoggleread={toggleRead}
		onvote={vote}
		{askingWhy}
		onreason={setReason}
		onsave={data.raindropConnected ? (event) => saveItem(event.shiftKey) : undefined}
	/>
	<SaveToRaindrop bind:this={raindrop} onmessage={(message) => (error = message)} />
</main>

<PullIndicator {pull} label={pull.armed || pull.busy ? 'Release to go back' : 'Pull to go back'}>
	{#snippet icon()}<ArrowLeft />{/snippet}
</PullIndicator>
