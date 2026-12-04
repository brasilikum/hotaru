<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { tick } from 'svelte';
	import { ArrowLeft, Merge, Pencil, Plus, Trash2 } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import { HotaruApiError } from '@hotaru/sdk';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage } from '#lib/submit.svelte.ts';
	import { MAX_TAG_LENGTH } from '#lib/tags.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type TagRow = (typeof data.tags)[number];

	const sources = (n: number) => (n === 1 ? '1 source' : `${n} sources`);
	const sourcesOf = (name: string) =>
		`${resolve('/(app)/sources')}?tag=${encodeURIComponent(name)}`;

	// Filtering the list, in the browser.
	let query = $state('');
	const visible = $derived.by(() => {
		const typed = query.trim().toLowerCase();
		return typed ? data.tags.filter((t) => t.name.toLowerCase().includes(typed)) : data.tags;
	});

	// New tag: a name and the sources that carry it.
	let newName = $state('');
	let sourceQuery = $state('');
	let picked = $state<string[]>([]);
	let creating = $state(false);
	const pickable = $derived.by(() => {
		const words = sourceQuery.toLowerCase().split(/\s+/).filter(Boolean);
		if (!words.length) return data.subscriptions;
		return data.subscriptions.filter((s) => {
			const haystack = [s.title, s.url, ...s.tags].join(' ').toLowerCase();
			return words.every((w) => haystack.includes(w));
		});
	});

	// Merging: the tags ticked in the list.
	let selected = $state<string[]>([]);
	let mergeName = $state('');
	let merging = $state(false);
	const chosen = $derived(data.tags.filter((t) => selected.includes(t.id)));
	$effect(() => {
		// Tags that went away (merged, deleted) leave the selection.
		const ids = new Set(data.tags.map((t) => t.id));
		if (selected.some((id) => !ids.has(id))) selected = selected.filter((id) => ids.has(id));
	});
	$effect(() => {
		// The first ticked tag names the merge until the user types their own.
		if (chosen.length && !mergeName) mergeName = chosen[0]!.name;
		if (!chosen.length) mergeName = '';
	});

	// Renaming, inline, one at a time.
	let renaming = $state<string | null>(null);
	let renameName = $state('');
	let saving = $state(false);

	async function startRename(tag: TagRow) {
		renaming = tag.id;
		renameName = tag.name;
		await tick();
		const field = document.getElementById(`rename-${tag.id}`) as HTMLInputElement | null;
		field?.select();
	}

	async function stopRename(id: string) {
		renaming = null;
		await tick();
		document.getElementById(`rename-${id}-button`)?.focus();
	}

	// A rename to a name another tag has asks to merge the two.
	let mergeOpen = $state(false);
	let conflict = $state<{ id: string; from: string; into: string; name: string } | null>(null);

	// Deleting asks first.
	let deleting = $state<TagRow | null>(null);
	let deleteOpen = $state(false);
	function askDelete(tag: TagRow) {
		deleting = tag;
		deleteOpen = true;
	}

	// What the last change did, shown until the next one. Changes go through the API (SI-558).
	let notice = $state('');
	/** A failed change, and where to show it: by the new-tag form, a rename, or the list. */
	let problem = $state<{ message: string; where: 'create' | 'list' | string } | null>(null);

	/** Runs a change; on success the page loads again and the notice says what it did. */
	async function change(where: string, call: () => Promise<string>): Promise<boolean> {
		notice = '';
		problem = null;
		try {
			const done = await call();
			await invalidateAll();
			notice = done;
			return true;
		} catch (e) {
			problem = { message: apiMessage(e), where };
			return false;
		}
	}

	async function create(event: SubmitEvent) {
		event.preventDefault();
		if (creating) return;
		creating = true;
		const ok = await change('create', async () => {
			const tag = await api.createTag({ name: newName.trim(), subscriptionIds: picked });
			return `Created “${tag.name}”.`;
		});
		creating = false;
		if (ok) {
			newName = '';
			sourceQuery = '';
			picked = [];
		}
	}

	async function merge(event: SubmitEvent) {
		event.preventDefault();
		if (merging) return;
		const ids = chosen.map((t) => t.id);
		if (ids.length < 2) {
			notice = '';
			problem = { message: 'Pick at least two tags to merge.', where: 'list' };
			return;
		}
		merging = true;
		const ok = await change('list', async () => {
			const tag = await api.mergeTags(ids, mergeName.trim());
			return `Merged into “${tag.name}”, now on ${sources(tag.sourceCount)}.`;
		});
		merging = false;
		if (ok) selected = [];
	}

	/** A name another tag has (in any case) asks first, then merges the two. */
	async function rename(event: SubmitEvent, tag: TagRow) {
		event.preventDefault();
		if (saving) return;
		const name = renameName.trim();
		saving = true;
		notice = '';
		problem = null;
		try {
			const renamed = await api.renameTag(tag.id, name);
			await invalidateAll();
			notice = `Renamed “${tag.name}” to “${renamed.name}”.`;
			await stopRename(tag.id);
		} catch (e) {
			if (e instanceof HotaruApiError && e.status === 409) {
				// The server names the tag that has the name already.
				const other = (e.body as { conflict?: { name?: string } } | undefined)?.conflict;
				conflict = { id: tag.id, from: tag.name, into: other?.name ?? name, name };
				mergeOpen = true;
			} else {
				problem = { message: apiMessage(e), where: tag.id };
			}
		} finally {
			saving = false;
		}
	}

	async function confirmMerge(event: SubmitEvent) {
		event.preventDefault();
		const pending = conflict;
		mergeOpen = false;
		renaming = null;
		if (!pending) return;
		await change('list', async () => {
			const tag = await api.renameTag(pending.id, pending.name, { merge: true });
			return `Merged into “${tag.name}”, now on ${sources(tag.sourceCount)}.`;
		});
	}

	async function remove(event: SubmitEvent) {
		event.preventDefault();
		const tag = deleting;
		deleteOpen = false;
		if (!tag) return;
		await change('list', async () => {
			await api.deleteTag(tag.id);
			return `Deleted “${tag.name}”. Its sources stay.`;
		});
	}

	const id = $props.id();
</script>

<svelte:head>
	<title>Tags · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<a class="back" href={resolve('/(app)/sources')}><ArrowLeft aria-hidden="true" /> Sources</a>
		<h1>Tags</h1>
		<p class="lede">
			Labels for your sources, like folders. A source can carry several. A tag lives as long as a
			source carries it.
		</p>
	</header>

	<Card aria-labelledby="{id}-new">
		<h2 id="{id}-new">New tag</h2>
		{#if data.subscriptions.length}
			<form class="create" onsubmit={create}>
				<label>
					Name
					<input
						name="name"
						bind:value={newName}
						maxlength={MAX_TAG_LENGTH}
						autocomplete="off"
						required
						aria-invalid={problem?.where === 'create' ? 'true' : undefined}
					/>
				</label>
				<fieldset>
					<legend>
						Sources <span class="quiet"
							>{picked.length ? `${picked.length} picked` : 'Pick at least one'}</span
						>
					</legend>
					<input
						type="search"
						bind:value={sourceQuery}
						placeholder="Filter by name, address or tag"
						aria-label="Filter sources"
						autocomplete="off"
					/>
					<ul class="picker" aria-label="Sources">
						{#each pickable as s (s.id)}
							<li>
								<label class="pick">
									<input type="checkbox" value={s.id} bind:group={picked} />
									<span class="pick-text">
										<span class="pick-title">{s.title}</span>
										{#if s.tags.length}<span class="pick-tags">{s.tags.join(', ')}</span>{/if}
									</span>
								</label>
							</li>
						{:else}
							<li class="none">No sources match.</li>
						{/each}
					</ul>
				</fieldset>
				{#if problem?.where === 'create'}<p role="alert">{problem.message}</p>{/if}
				<div class="actions">
					<Button variant="primary" loading={creating} disabled={!picked.length}>
						{#snippet icon()}<Plus />{/snippet}
						Create tag
					</Button>
				</div>
			</form>
		{:else}
			<p class="quiet">Follow a source first: a tag lives on the sources that carry it.</p>
		{/if}
	</Card>

	<section class="list" aria-labelledby="{id}-yours">
		<h2 id="{id}-yours">Your tags</h2>

		<div role="status" class="notice">{notice}</div>
		{#if problem?.where === 'list'}<p role="alert">
				{problem.message}
			</p>{/if}

		{#if data.tags.length}
			{#if data.tags.length > 8}
				<label class="filter">
					Filter
					<input type="search" bind:value={query} autocomplete="off" />
				</label>
			{/if}

			{#if chosen.length >= 2}
				<form class="merge" aria-label="Merge tags" onsubmit={merge}>
					<label>
						Merge {chosen.length} tags into
						<input name="name" bind:value={mergeName} maxlength={MAX_TAG_LENGTH} required />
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
				<p class="quiet">Tick two or more tags to merge them.</p>
			{/if}

			<ul class="tags">
				{#each visible as tag (tag.id)}
					<li class={{ editing: renaming === tag.id }}>
						<label class="tick">
							<input type="checkbox" value={tag.id} bind:group={selected} />
							<span class="visually-hidden">Select {tag.name}</span>
						</label>
						{#if renaming === tag.id}
							<form
								class="rename"
								aria-label="Rename {tag.name}"
								onsubmit={(event) => rename(event, tag)}
							>
								<label class="rename-field">
									<span class="visually-hidden">New name for {tag.name}</span>
									<input
										id="rename-{tag.id}"
										name="name"
										bind:value={renameName}
										maxlength={MAX_TAG_LENGTH}
										required
										autocomplete="off"
										onkeydown={(event) => {
											if (event.key === 'Escape') {
												event.preventDefault();
												stopRename(tag.id);
											}
										}}
									/>
								</label>
								<Button type="button" variant="ghost" onclick={() => stopRename(tag.id)}
									>Cancel</Button
								>
								<Button loading={saving}>Save</Button>
								{#if problem?.where === tag.id}
									<p role="alert" class="rename-error">{problem.message}</p>
								{/if}
							</form>
						{:else}
							<span class="tag-text">
								<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved, plus a query -->
								<a href={sourcesOf(tag.name)} class="tag-name">{tag.name}</a>
								<span class="count">{sources(tag.sourceCount)}</span>
							</span>
							<span class="row-actions">
								<Button
									variant="ghost"
									size="sm"
									id="rename-{tag.id}-button"
									aria-label="Rename {tag.name}"
									title="Rename"
									onclick={() => startRename(tag)}
								>
									{#snippet icon()}<Pencil />{/snippet}
								</Button>
								<Button
									variant="ghost"
									size="sm"
									aria-label="Delete {tag.name}"
									title="Delete"
									onclick={() => askDelete(tag)}
								>
									{#snippet icon()}<Trash2 />{/snippet}
								</Button>
							</span>
						{/if}
					</li>
				{:else}
					<li class="none">No tags match.</li>
				{/each}
			</ul>
		{:else}
			<p class="lede">
				No tags yet. Create one above, or give a source tags on the
				<a href={resolve('/(app)/sources')}>Sources</a> page.
			</p>
		{/if}
	</section>
</main>

<Dialog bind:open={mergeOpen} title="Merge “{conflict?.from}” into “{conflict?.into}”?">
	<p>
		You already have a tag “{conflict?.into}”. Merging puts the sources of both under one tag, “{conflict?.name}”.
	</p>
	{#snippet actions()}
		<Button onclick={() => (mergeOpen = false)}>Cancel</Button>
		<form onsubmit={confirmMerge}>
			<Button variant="primary">
				{#snippet icon()}<Merge />{/snippet}
				Merge
			</Button>
		</form>
	{/snippet}
</Dialog>

<Dialog bind:open={deleteOpen} title="Delete the tag “{deleting?.name}”?">
	<p>
		It comes off {deleting ? sources(deleting.sourceCount) : 'its sources'}. The sources stay, and
		so do their items.
	</p>
	{#snippet actions()}
		<Button onclick={() => (deleteOpen = false)}>Cancel</Button>
		<form onsubmit={remove}>
			<Button variant="danger">Delete</Button>
		</form>
	{/snippet}
</Dialog>

<style>
	.back {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-height: var(--hit);
		font-size: var(--text-sm);
		color: var(--ink-2);
		text-decoration: none;
	}

	.back:hover {
		color: var(--ink);
	}

	.back :global(svg) {
		width: 16px;
		height: 16px;
	}

	.quiet,
	.count,
	.pick-tags {
		color: var(--ink-3);
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
	}

	.create {
		display: grid;
		gap: var(--space-4);
		max-width: 36rem;
	}

	fieldset {
		display: grid;
		gap: var(--space-2);
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}

	legend {
		padding: 0;
		margin-bottom: var(--space-1);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--ink-2);
	}

	fieldset input[type='search'] {
		margin-top: 0;
	}

	.picker {
		max-height: 18rem;
		margin: 0;
		padding: var(--space-1);
		overflow-y: auto;
		list-style: none;
		background: var(--night-0);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-m);
		overscroll-behavior: contain;
	}

	.pick {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--hit);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-s);
		cursor: pointer;
	}

	.pick:hover {
		background: var(--night-3);
	}

	.pick input,
	.tick input {
		flex: none;
		width: 1.15rem;
		height: 1.15rem;
		margin: 0;
		accent-color: var(--firefly-line);
	}

	.pick-text {
		display: grid;
		min-width: 0;
	}

	.pick-title {
		color: var(--ink);
		font-weight: var(--weight-regular);
		overflow-wrap: anywhere;
	}

	.none {
		padding: var(--space-3);
		color: var(--ink-3);
		font-size: var(--text-sm);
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

	.filter {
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

	.tags {
		margin: 0;
		padding: 0;
		list-style: none;
		border-top: 1px solid var(--line-strong);
	}

	.tags li {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: 3.5rem;
		padding: var(--space-1) 0;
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

	.tag-text {
		display: grid;
		flex: 1;
		min-width: 0;
	}

	.tag-name {
		color: var(--ink);
		font-weight: var(--weight-medium);
		text-decoration: none;
		overflow-wrap: anywhere;
	}

	.tag-name:hover {
		text-decoration: underline;
		text-decoration-color: var(--firefly-line);
	}

	.row-actions {
		display: flex;
		gap: var(--space-1);
		padding-right: var(--space-2);
	}

	.rename {
		display: flex;
		flex: 1;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		padding-right: var(--space-2);
	}

	.rename-field {
		flex: 1 1 14rem;
	}

	.rename-field input {
		margin-top: 0;
	}

	.rename-error {
		flex-basis: 100%;
	}

	@media (max-width: 719px) {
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
