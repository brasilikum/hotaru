<!--
	Settings → Keywords (SI-537): the topics the AI gives your items, and how much you care about
	each. Changes are saved as they are made, through /api/v1/keywords. docs/keywords.md
-->
<script lang="ts">
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import { resolve } from '$app/paths';
	import { HotaruApiError, type Keyword } from '@hotaru/sdk';
	import { Merge, Pencil, Plus, Trash2 } from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Slider from '#lib/components/ui/Slider.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** The same as MAX_KEYWORD_LENGTH in @hotaru/core's keywords.ts. */
	const MAX_KEYWORD_LENGTH = 40;

	// The list as it is now: the page's own after the first load, changed in place as changes are
	// saved.
	let keywords = $state<Keyword[]>(untrack(() => data.keywords));
	let notice = $state('');
	let problem = $state('');

	const items = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`);
	const weightText = (weight: number) =>
		weight === 0 ? 'Neutral' : weight > 0 ? `+${weight} · more` : `−${-weight} · less`;
	const streamOf = (id: string) => `${resolve('/(app)')}?${new URLSearchParams({ keyword: id })}`;
	const message = (e: unknown) =>
		e instanceof HotaruApiError ? (e.detail ?? e.message) : 'Couldn’t save that. Try again.';

	async function reload() {
		keywords = await api.keywords();
	}

	/** Puts a saved keyword back into the list. */
	function replace(saved: Keyword) {
		keywords = keywords.map((k) => (k.id === saved.id ? saved : k));
	}

	// Sorting and filtering the list, in the browser.
	type Order = 'name' | 'items' | 'weight';
	let order = $state<Order>('name');
	let query = $state('');
	const visible = $derived.by(() => {
		const typed = query.trim().toLowerCase();
		const found = typed ? keywords.filter((k) => k.name.toLowerCase().includes(typed)) : keywords;
		const byName = (a: Keyword, b: Keyword) =>
			a.name.toLowerCase().localeCompare(b.name.toLowerCase());
		return [...found].sort((a, b) =>
			order === 'items'
				? b.itemCount - a.itemCount || byName(a, b)
				: order === 'weight'
					? b.weight - a.weight || byName(a, b)
					: byName(a, b)
		);
	});

	// A new keyword, with a weight before any item has it.
	let newName = $state('');
	let newWeight = $state(0);
	let creating = $state(false);

	async function create(event: SubmitEvent) {
		event.preventDefault();
		creating = true;
		problem = '';
		try {
			const keyword = await api.createKeyword({ name: newName, weight: newWeight });
			keywords = [...keywords, keyword];
			notice = `Added “${keyword.name}”.`;
			newName = '';
			newWeight = 0;
		} catch (e) {
			problem = message(e);
		} finally {
			creating = false;
		}
	}

	// Weight and pause: saved when the slider is let go, or the switch flipped. Arrow keys save on
	// every press, so only the reply to a keyword's latest save is applied: an older one would
	// set the slider back while it's still moving.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never rendered
	const latestSave = new Map<string, number>();
	let saves = 0;
	async function save(keyword: Keyword, patch: { weight?: number; paused?: boolean }) {
		problem = '';
		const ticket = ++saves;
		latestSave.set(keyword.id, ticket);
		try {
			const saved = await api.updateKeyword(keyword.id, patch);
			if (latestSave.get(keyword.id) === ticket) replace(saved);
		} catch (e) {
			problem = message(e);
			await reload();
		}
	}

	// Renaming, inline, one at a time. A name another keyword has asks to merge the two.
	let renaming = $state<string | null>(null);
	let renameName = $state('');
	let saving = $state(false);
	let conflict = $state<{ id: string; from: string; into: string; name: string } | null>(null);
	let conflictOpen = $state(false);

	async function startRename(keyword: Keyword) {
		renaming = keyword.id;
		renameName = keyword.name;
		await tick();
		(document.getElementById(`rename-${keyword.id}`) as HTMLInputElement | null)?.select();
	}

	async function stopRename(id: string) {
		renaming = null;
		await tick();
		document.getElementById(`rename-${id}-button`)?.focus();
	}

	async function rename(event: SubmitEvent, keyword: Keyword, merge = false) {
		event.preventDefault();
		saving = true;
		problem = '';
		try {
			const saved = await api.updateKeyword(keyword.id, { name: renameName, merge });
			if (merge) {
				await reload();
				notice = `Merged into “${saved.name}”, now on ${items(saved.itemCount)}.`;
			} else {
				replace(saved);
				notice = `Renamed “${keyword.name}” to “${saved.name}”.`;
			}
			conflictOpen = false;
			await stopRename(keyword.id);
		} catch (e) {
			if (e instanceof HotaruApiError && e.status === 409) {
				const other = keywords.find(
					(k) => k.id !== keyword.id && k.name.toLowerCase() === renameName.trim().toLowerCase()
				);
				conflict = {
					id: keyword.id,
					from: keyword.name,
					into: other?.name ?? renameName,
					name: renameName.trim()
				};
				conflictOpen = true;
			} else problem = message(e);
		} finally {
			saving = false;
		}
	}

	async function confirmMerge(event: SubmitEvent) {
		const keyword = keywords.find((k) => k.id === conflict?.id);
		if (keyword && conflict) {
			renameName = conflict.name;
			await rename(event, keyword, true);
		}
	}

	// Merging: the keywords ticked in the list.
	let selected = $state<string[]>([]);
	let mergeName = $state('');
	let merging = $state(false);
	const chosen = $derived(keywords.filter((k) => selected.includes(k.id)));
	$effect(() => {
		// The first ticked keyword names the merge until the user types their own.
		if (chosen.length && !mergeName) mergeName = chosen[0]!.name;
		if (!chosen.length) mergeName = '';
	});

	async function merge(event: SubmitEvent) {
		event.preventDefault();
		merging = true;
		problem = '';
		try {
			const saved = await api.mergeKeywords(selected, mergeName);
			await reload();
			selected = [];
			notice = `Merged into “${saved.name}”, now on ${items(saved.itemCount)}.`;
		} catch (e) {
			problem = message(e);
		} finally {
			merging = false;
		}
	}

	// Deleting asks first.
	let deleting = $state<Keyword | null>(null);
	let deleteOpen = $state(false);

	async function remove() {
		const keyword = deleting;
		deleteOpen = false;
		if (!keyword) return;
		problem = '';
		try {
			await api.deleteKeyword(keyword.id);
			keywords = keywords.filter((k) => k.id !== keyword.id);
			selected = selected.filter((id) => id !== keyword.id);
			notice = `Deleted “${keyword.name}”. Its items stay.`;
		} catch (e) {
			problem = message(e);
		}
	}

	const id = $props.id();
</script>

<svelte:head>
	<title>Keywords · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Keywords</h1>
		<p class="lede">
			The topics of your items. The AI gives every item that passes the gate one to five keywords,
			reusing yours where they fit. Weigh a keyword up for more of it, or down for less: ranking
			reads the weights as they are, so a change counts at once.
		</p>
	</header>

	{#if aiOff()}<AiOff lead="AI keywords are off." />{/if}

	<Card aria-labelledby="{id}-new">
		<h2 id="{id}-new">New keyword</h2>
		<p class="note">
			Add a topic before any item has it, for example to weigh it down from the start.
		</p>
		<form class="create" onsubmit={create}>
			<label>
				Name
				<input bind:value={newName} maxlength={MAX_KEYWORD_LENGTH} autocomplete="off" required />
			</label>
			<Slider
				label="Weight"
				min={-100}
				max={100}
				step={5}
				bind:value={newWeight}
				format={weightText}
			/>
			<div class="actions">
				<Button variant="primary" loading={creating}>
					{#snippet icon()}<Plus />{/snippet}
					Add keyword
				</Button>
			</div>
		</form>
	</Card>

	<section class="list" aria-labelledby="{id}-yours">
		<h2 id="{id}-yours">Your keywords</h2>

		<div role="status" class="notice">{notice}</div>
		{#if problem}<p role="alert">{problem}</p>{/if}

		{#if keywords.length}
			<div class="tools">
				<label class="filter">
					Filter
					<input type="search" bind:value={query} autocomplete="off" />
				</label>
				<label>
					Sort by
					<select bind:value={order}>
						<option value="name">Name</option>
						<option value="items">Most items</option>
						<option value="weight">Weight</option>
					</select>
				</label>
			</div>

			{#if chosen.length >= 2}
				<form class="merge" aria-label="Merge keywords" onsubmit={merge}>
					<label>
						Merge {chosen.length} keywords into
						<input bind:value={mergeName} maxlength={MAX_KEYWORD_LENGTH} required />
					</label>
					<div class="merge-actions">
						<Button type="button" variant="ghost" onclick={() => (selected = [])}>Clear</Button>
						<Button loading={merging}>
							{#snippet icon()}<Merge />{/snippet}
							Merge
						</Button>
					</div>
				</form>
			{:else}
				<p class="note">Tick two or more keywords to merge them.</p>
			{/if}

			<ul class="keywords">
				{#each visible as keyword (keyword.id)}
					<li class={{ paused: keyword.paused }}>
						<label class="tick">
							<input type="checkbox" value={keyword.id} bind:group={selected} />
							<span class="visually-hidden">Select {keyword.name}</span>
						</label>
						<div class="row">
							{#if renaming === keyword.id}
								<form
									class="rename"
									aria-label="Rename {keyword.name}"
									onsubmit={(event) => rename(event, keyword)}
								>
									<label class="rename-field">
										<span class="visually-hidden">New name for {keyword.name}</span>
										<input
											id="rename-{keyword.id}"
											bind:value={renameName}
											maxlength={MAX_KEYWORD_LENGTH}
											required
											autocomplete="off"
											onkeydown={(event) => {
												if (event.key === 'Escape') {
													event.preventDefault();
													stopRename(keyword.id);
												}
											}}
										/>
									</label>
									<Button type="button" variant="ghost" onclick={() => stopRename(keyword.id)}
										>Cancel</Button
									>
									<Button loading={saving}>Save</Button>
								</form>
							{:else}
								<div class="head">
									<span class="name-text">
										<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in streamOf -->
										<a href={streamOf(keyword.id)} class="name">{keyword.name}</a>
										<span class="count">{items(keyword.itemCount)}</span>
									</span>
									<span class="row-actions">
										<Button
											variant="ghost"
											size="sm"
											id="rename-{keyword.id}-button"
											aria-label="Rename {keyword.name}"
											title="Rename"
											onclick={() => startRename(keyword)}
										>
											{#snippet icon()}<Pencil />{/snippet}
										</Button>
										<Button
											variant="ghost"
											size="sm"
											aria-label="Delete {keyword.name}"
											title="Delete"
											onclick={() => {
												deleting = keyword;
												deleteOpen = true;
											}}
										>
											{#snippet icon()}<Trash2 />{/snippet}
										</Button>
									</span>
								</div>
							{/if}
							<div class="controls">
								<Slider
									class="weight"
									label="Weight"
									aria-label="Weight of {keyword.name}"
									min={-100}
									max={100}
									step={5}
									bind:value={keyword.weight}
									format={weightText}
									onchange={() => save(keyword, { weight: keyword.weight })}
								/>
								<Toggle
									label="Paused"
									hint="Not given to new items, its weight doesn’t count"
									bind:checked={keyword.paused}
									onchange={() => save(keyword, { paused: keyword.paused })}
								/>
							</div>
						</div>
					</li>
				{:else}
					<li class="none">No keywords match.</li>
				{/each}
			</ul>
		{:else}
			<p class="lede">
				No keywords yet. They come with new items, once the Keywords stage runs. Turn it on or off
				under <a href={resolve('/(app)/settings/executions')}>Executions</a>.
			</p>
		{/if}
	</section>

	<p class="note">
		Keywords are a paid stage, written by GPT-6 Luna from the start of each item’s text: one short
		call per item. What it costs is under <a href={resolve('/(app)/settings/costs')}>Costs</a>. The
		stage is skipped while you’re over your monthly budget.
	</p>
</main>

<Dialog bind:open={conflictOpen} title="Merge “{conflict?.from}” into “{conflict?.into}”?">
	<p>
		You already have a keyword “{conflict?.into}”. Merging puts the items of both under one keyword,
		“{conflict?.name}”, which keeps the weight of “{conflict?.into}”.
	</p>
	{#snippet actions()}
		<Button onclick={() => (conflictOpen = false)}>Cancel</Button>
		<form onsubmit={confirmMerge}>
			<Button variant="primary" loading={saving}>
				{#snippet icon()}<Merge />{/snippet}
				Merge
			</Button>
		</form>
	{/snippet}
</Dialog>

<Dialog bind:open={deleteOpen} title="Delete the keyword “{deleting?.name}”?">
	<p>
		It comes off {deleting ? items(deleting.itemCount) : 'its items'}, and its weight is gone. The
		items stay. New items can get it again; pause it instead to keep it off them.
	</p>
	{#snippet actions()}
		<Button onclick={() => (deleteOpen = false)}>Cancel</Button>
		<Button variant="danger" onclick={remove}>Delete</Button>
	{/snippet}
</Dialog>

<style>
	.note,
	.count {
		color: var(--ink-3);
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
	}

	.create {
		display: grid;
		gap: var(--space-4);
		max-width: 36rem;
	}

	.actions {
		display: flex;
		justify-content: flex-end;
	}

	.list {
		display: grid;
		gap: var(--space-4);
	}

	.notice {
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.notice:empty {
		display: none;
	}

	.tools {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}

	.filter {
		flex: 1 1 16rem;
		max-width: 24rem;
	}

	.merge {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: var(--space-3);
		padding: var(--space-4);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
	}

	.merge label {
		flex: 1 1 16rem;
	}

	.merge-actions {
		display: flex;
		gap: var(--space-2);
	}

	.keywords {
		margin: 0;
		padding: 0;
		list-style: none;
		border-top: 1px solid var(--line-strong);
	}

	.keywords li {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-3) 0;
		border-bottom: 1px solid var(--line);
	}

	.tick {
		display: grid;
		place-items: center;
		flex: none;
		width: var(--hit);
		height: var(--hit);
		cursor: pointer;
	}

	.tick input {
		width: 1.15rem;
		height: 1.15rem;
		margin: 0;
		accent-color: var(--firefly-line);
	}

	.row {
		display: grid;
		flex: 1;
		gap: var(--space-2);
		min-width: 0;
		padding-right: var(--space-2);
	}

	.head {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--hit);
	}

	.name-text {
		display: grid;
		flex: 1;
		min-width: 0;
	}

	.name {
		color: var(--ink);
		font-weight: var(--weight-medium);
		text-decoration: none;
		overflow-wrap: anywhere;
	}

	.name:hover {
		text-decoration: underline;
		text-decoration-color: var(--firefly-line);
	}

	.paused .name {
		color: var(--ink-3);
		text-decoration: line-through;
	}

	.row-actions {
		display: flex;
		gap: var(--space-1);
	}

	.controls {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 16rem);
		align-items: end;
		gap: var(--space-5);
	}

	.rename {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.rename-field {
		flex: 1 1 14rem;
	}

	.rename-field input {
		margin-top: 0;
	}

	.none {
		padding: var(--space-3);
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	@media (max-width: 719px) {
		.controls {
			grid-template-columns: minmax(0, 1fr);
			gap: var(--space-3);
		}

		.merge-actions,
		.actions {
			width: 100%;
			flex-direction: column-reverse;
		}

		.merge-actions :global(.button),
		.actions :global(.button) {
			width: 100%;
		}
	}
</style>
