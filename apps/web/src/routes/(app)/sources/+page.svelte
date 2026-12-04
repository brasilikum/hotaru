<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { tick, untrack } from 'svelte';
	import {
		ArrowDown,
		ArrowUp,
		ArrowUpDown,
		Bell,
		BellRing,
		Pencil,
		RefreshCw,
		Tags
	} from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Slider from '#lib/components/ui/Slider.svelte';
	import Tag from '#lib/components/ui/Tag.svelte';
	import TagInput from '#lib/components/ui/TagInput.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { dateTime as formatDateTime } from '#lib/dates.ts';
	import AddSource from '#lib/sources/AddSource.svelte';
	import RecipeSection from '#lib/sources/RecipeSection.svelte';
	import { ADDRESS_LABELS, fetchedAddress, SOURCE_TYPE_LABELS } from '#lib/sources/types.ts';
	import {
		DEFAULT_SORT,
		loadSort,
		saveSort,
		sortSources,
		toggleSort,
		type SortColumn
	} from '#lib/sources/sort.ts';
	import { MAX_TAG_LENGTH, MAX_TAGS } from '#lib/tags.ts';
	import { WEIGHT_STEPS, weightStepIndex, type RefreshResponse } from '@hotaru/sdk';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type Subscription = (typeof data.subscriptions)[number];

	/** The weight's step on the slider (SI-538), and its name. */
	const stepIndex = weightStepIndex;
	const stepLabel = (index: number) => WEIGHT_STEPS[index]?.label ?? '';
	const NEUTRAL_STEP = 2;

	type Status = { label: string; tone: 'signal' | 'lantern' | 'ember' | 'quiet' };
	const STATUS: Record<string, Status> = {
		ok: { label: 'OK', tone: 'quiet' },
		failing: { label: 'Failing', tone: 'lantern' },
		dead: { label: 'Dead', tone: 'ember' },
		hibernating: { label: 'Hibernating', tone: 'quiet' }
	};
	const status = (key: string): Status => STATUS[key] ?? { label: key, tone: 'quiet' };

	const dates = dateSettings();
	const dateTime = (d: Date | null) => (d ? formatDateTime(d, dates()) : '—');

	/** 900 → "15 min", 28800 → "8 h", 604800 → "7 d". */
	function duration(seconds: number | null) {
		if (seconds == null) return '—';
		if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
		if (seconds < 86_400) return `${Math.round((seconds / 3600) * 10) / 10} h`;
		return `${Math.round((seconds / 86_400) * 10) / 10} d`;
	}

	const counts = $derived(
		data.subscriptions.reduce<Record<string, number>>((all, s) => {
			all[s.status] = (all[s.status] ?? 0) + 1;
			return all;
		}, {})
	);
	const pausedCount = $derived(data.subscriptions.filter((s) => s.paused).length);

	// Filtering, in the browser: the list is at most a few thousand rows.
	let query = $state('');
	/** `?tag=News` filters by that tag, so the Tags page can link here. */
	const tagFilter = (name: string | null) => {
		const tag = name && data.tags.find((t) => t.toLowerCase() === name.toLowerCase());
		return tag ? `tag:${tag}` : null;
	};
	const urlTag = $derived(page.url.searchParams.get('tag'));
	let show = $state<'all' | 'paused' | 'attention' | string>(
		untrack(() => tagFilter(urlTag) ?? 'all')
	);
	$effect(() => {
		const fromUrl = tagFilter(urlTag);
		if (fromUrl) untrack(() => (show = fromUrl));
	});

	/** The sorted column, kept per device. Loaded after hydration, so the server's order matches. */
	let sort = $state(DEFAULT_SORT);
	let sortLoaded = false;
	$effect(() => {
		const current = sort;
		if (!sortLoaded) {
			sortLoaded = true;
			sort = loadSort();
			return;
		}
		saveSort(current);
	});
	const COLUMNS: { column: SortColumn; label: string; class?: string }[] = [
		{ column: 'source', label: 'Source' },
		{ column: 'status', label: 'Status' },
		{ column: 'lastFetchedAt', label: 'Last check', class: 'wide secondary' },
		{ column: 'nextFetchAt', label: 'Next check', class: 'wide' },
		{ column: 'interval', label: 'Interval', class: 'wide secondary' },
		{ column: 'lastItemAt', label: 'Newest item', class: 'wide tertiary' }
	];

	const visible = $derived.by(() => {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		const matching = data.subscriptions.filter((s) => {
			if (show === 'paused' && !s.paused) return false;
			if (show === 'attention' && s.status !== 'failing' && s.status !== 'dead') return false;
			if (show.startsWith('tag:') && !s.tags.includes(show.slice(4))) return false;
			if (!words.length) return true;
			const haystack = [s.title, s.url, s.siteUrl ?? '', ...s.tags].join(' ').toLowerCase();
			return words.every((w) => haystack.includes(w));
		});
		return sortSources(matching, sort);
	});
	const filtered = $derived(query.trim() !== '' || show !== 'all');

	// A tag goes away with its last source; don't keep filtering by it.
	$effect(() => {
		if (show.startsWith('tag:') && !data.tags.includes(show.slice(4))) show = 'all';
	});

	/** The source whose refresh is running, for the button's loading state. */
	let refreshing = $state<string | null>(null);
	/** The subscription open for editing, one at a time. */
	let editing = $state<string | null>(null);
	let saving = $state(false);
	/** The subscription waiting for the unsubscribe confirmation. */
	let removing = $state<Subscription | null>(null);
	let confirmOpen = $state(false);

	async function edit(s: Subscription) {
		editing = editing === s.id ? null : s.id;
		if (editing) {
			await tick();
			document.getElementById(`edit-${s.id}-title`)?.focus();
		}
	}

	/**
	 * `?edit=<subscription id>` opens that source's editor, so other clients can link to one
	 * source: the browser extension's "Open in Hotaru" (SI-570).
	 */
	const urlEdit = $derived(page.url.searchParams.get('edit'));
	$effect(() => {
		const id = urlEdit;
		if (!id) return;
		untrack(() => {
			const s = data.subscriptions.find((x) => x.id === id);
			if (!s || editing === s.id) return;
			query = '';
			show = 'all';
			void edit(s);
		});
	});

	function closeEditor(s: Subscription) {
		editing = null;
		document.getElementById(`edit-${s.id}-button`)?.focus();
	}

	function askUnsubscribe(s: Subscription) {
		removing = s;
		confirmOpen = true;
	}

	// What the last change did, shown until the next one. Changes go through the API (SI-558).
	/** A refresh's outcome, next to its source. */
	let refreshed = $state<{ sourceId: string; message: string } | null>(null);
	/** The subscription last saved, for "Saved." next to it. */
	let savedId = $state<string | null>(null);
	/** The title of the source just unsubscribed from. */
	let removedTitle = $state<string | null>(null);
	/** A change that failed. */
	let problem = $state('');

	function clearResults() {
		refreshed = null;
		savedId = null;
		removedTitle = null;
		problem = '';
	}

	const refreshMessage = (result: RefreshResponse) =>
		result.outcome === 'failed'
			? `Failed: ${result.error?.message}`
			: result.outcome === 'not_modified'
				? 'Unchanged since the last fetch.'
				: `${result.newItems} new items.`;

	async function refresh(event: SubmitEvent, s: Subscription) {
		event.preventDefault();
		if (refreshing) return;
		clearResults();
		refreshing = s.sourceId;
		try {
			const result = await api.refreshSource(s.sourceId);
			await invalidateAll();
			refreshed = { sourceId: s.sourceId, message: refreshMessage(result) };
		} catch (e) {
			problem = apiMessage(e, 'Couldn’t refresh that source. Try again.');
		} finally {
			refreshing = null;
		}
	}

	async function save(event: SubmitEvent, s: Subscription) {
		event.preventDefault();
		if (saving) return;
		const fields = new FormData(event.currentTarget as HTMLFormElement);
		// The slider offers steps. A weight set through the API between steps stays as it is
		// until the slider is moved.
		const step = WEIGHT_STEPS[Number(fields.get('weightStep'))];
		const moved = fields.get('weightStep') !== String(stepIndex(s.weight));
		clearResults();
		saving = true;
		try {
			await api.updateSubscription(s.id, {
				weight: step && moved ? step.weight : undefined,
				title: String(fields.get('title') ?? '').trim(),
				paused: fields.get('paused') === 'on',
				fullArticle: fields.get('fullArticle') === 'on',
				alwaysShow: fields.get('alwaysShow') === 'on',
				notify: fields.get('notify') === 'on',
				// "News, Tech , ,AI": the server cleans up the rest.
				tags: String(fields.get('tags') ?? '').split(',')
			});
			await invalidateAll();
			savedId = s.id;
			closeEditor(s);
		} catch (e) {
			problem = apiMessage(e);
		} finally {
			saving = false;
		}
	}

	/** "Notify me" (SI-583), straight from the list: one click, no editor. */
	let notifying = $state<string | null>(null);
	async function toggleNotify(s: Subscription) {
		if (notifying) return;
		clearResults();
		notifying = s.id;
		try {
			await api.updateSubscription(s.id, { notify: !s.notify });
			await invalidateAll();
		} catch (e) {
			problem = apiMessage(e);
		} finally {
			notifying = null;
		}
	}

	async function unsubscribe(event: SubmitEvent) {
		event.preventDefault();
		const s = removing;
		if (!s) return;
		clearResults();
		confirmOpen = false;
		editing = null;
		try {
			await api.unsubscribe(s.id);
			await invalidateAll();
			removedTitle = s.title;
		} catch (e) {
			problem = apiMessage(e, 'Couldn’t unsubscribe. Try again.');
		}
	}

	/** After adding a source, show it: clear the filter so the new row is in the list. */
	function showNew() {
		query = '';
		show = 'all';
	}
</script>

<svelte:window
	onkeydown={(e) => {
		// Escape closes the open editor, unless the unsubscribe dialog is in front of it.
		if (e.key !== 'Escape' || !editing || confirmOpen) return;
		const open = data.subscriptions.find((s) => s.id === editing);
		if (open) closeEditor(open);
	}}
/>

<svelte:head>
	<title>Sources · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Sources</h1>
		<p class="lede">
			Each source is checked as often as it posts, from every 15 minutes to once a week.
		</p>
	</header>

	<AddSource tags={data.tags} onfollowed={showNew} />

	{#if removedTitle}
		<p role="status" class="notice">Unsubscribed from {removedTitle}.</p>
	{/if}
	{#if problem}<p role="alert">{problem}</p>{/if}

	{#if data.subscriptions.length}
		<section class="list" aria-labelledby="your-sources">
			<h2 id="your-sources" class="visually-hidden">Your sources</h2>
			<dl class="summary">
				<div>
					<dt>Sources</dt>
					<dd>{data.subscriptions.length}</dd>
				</div>
				{#each Object.entries(counts) as [key, count] (key)}
					<div>
						<dt>{status(key).label}</dt>
						<dd>{count}</dd>
					</div>
				{/each}
				{#if pausedCount}
					<div>
						<dt>Paused</dt>
						<dd>{pausedCount}</dd>
					</div>
				{/if}
			</dl>

			<div class="filters" role="search">
				<label class="query">
					Filter
					<input
						type="search"
						bind:value={query}
						placeholder="Name, address or tag"
						autocomplete="off"
					/>
				</label>
				<label>
					Show
					<select bind:value={show}>
						<option value="all">All sources</option>
						<option value="attention">Failing or dead</option>
						<option value="paused">Paused</option>
						{#if data.tags.length}
							<optgroup label="Tag">
								{#each data.tags as tag (tag)}<option value="tag:{tag}">{tag}</option>{/each}
							</optgroup>
						{/if}
					</select>
				</label>
				<Button variant="ghost" href={resolve('/(app)/tags')}>
					{#snippet icon()}<Tags />{/snippet}
					Manage tags
				</Button>
			</div>
			<p class="count" role="status">
				{#if filtered}
					{visible.length} of {data.subscriptions.length} sources
				{/if}
			</p>

			{#if visible.length}
				<div class="table-scroll">
					<table>
						<thead>
							<tr>
								{#each COLUMNS as c (c.column)}
									{@const sorted = sort.column === c.column}
									<th
										class={c.class}
										aria-sort={sorted
											? sort.direction === 'asc'
												? 'ascending'
												: 'descending'
											: undefined}
									>
										<button
											type="button"
											class={['sort', { sorted }]}
											onclick={() => (sort = toggleSort(sort, c.column))}
										>
											{c.label}
											{#if !sorted}<ArrowUpDown
													aria-hidden="true"
												/>{:else if sort.direction === 'asc'}<ArrowUp
													aria-hidden="true"
												/>{:else}<ArrowDown aria-hidden="true" />{/if}
										</button>
									</th>
								{/each}
								<th><span class="visually-hidden">Actions</span></th>
							</tr>
						</thead>
						<tbody>
							{#each visible as s (s.id)}
								<tr class={{ paused: s.paused, open: editing === s.id }}>
									<td class="source">
										<span class="title">{s.title}</span>
										{#if s.paused || s.recipeBroken || s.tags.length || stepIndex(s.weight) !== NEUTRAL_STEP}
											<span class="labels">
												{#if s.recipeBroken}<Tag tone="ember">Recipe broken</Tag>{/if}
												{#if s.paused}<Tag tone="quiet">Paused</Tag>{/if}
												{#if stepIndex(s.weight) !== NEUTRAL_STEP}<Tag tone="quiet"
														>Weight: {stepLabel(stepIndex(s.weight))}</Tag
													>{/if}
												{#each s.tags as tag (tag)}<Tag>{tag}</Tag>{/each}
											</span>
										{/if}
										{#if s.lastError}<small class="error"
												>{s.lastError}{s.consecutiveFailures > 1
													? ` (${s.consecutiveFailures} times in a row)`
													: ''}</small
											>{/if}
									</td>
									<td><Tag tone={status(s.status).tone} dot>{status(s.status).label}</Tag></td>
									<td class="wide secondary">{dateTime(s.lastFetchedAt)}</td>
									<td class="wide">
										{s.type === 'link' ? '—' : s.nextFetchAt ? dateTime(s.nextFetchAt) : 'Now'}
									</td>
									<td class="wide secondary">{duration(s.fetchIntervalSeconds)}</td>
									<td class="wide tertiary">{dateTime(s.lastItemAt)}</td>
									<td class="actions">
										<div class="row-actions">
											{#if s.type !== 'link'}
												<form onsubmit={(event) => refresh(event, s)}>
													<Button
														variant="ghost"
														size="sm"
														loading={refreshing === s.sourceId}
														aria-label="Refresh {s.title} now"
														title="Refresh now"
													>
														{#snippet icon()}<RefreshCw />{/snippet}
													</Button>
												</form>
											{/if}
											<Button
												variant="ghost"
												size="sm"
												class={['notify', { on: s.notify }]}
												loading={notifying === s.id}
												aria-pressed={s.notify}
												aria-label="Notify me about {s.title}"
												title={s.notify ? 'Notifying you about new items' : 'Notify me'}
												onclick={() => toggleNotify(s)}
											>
												{#snippet icon()}{#if s.notify}<BellRing />{:else}<Bell />{/if}{/snippet}
											</Button>
											<Button
												variant="ghost"
												size="sm"
												id="edit-{s.id}-button"
												aria-label="Edit {s.title}"
												title="Edit"
												aria-expanded={editing === s.id}
												aria-controls="edit-{s.id}"
												onclick={() => edit(s)}
											>
												{#snippet icon()}<Pencil />{/snippet}
											</Button>
										</div>
										{#if refreshed?.sourceId === s.sourceId}
											<small role="status">{refreshed.message}</small>
										{/if}
										{#if savedId === s.id && editing !== s.id}
											<small role="status">Saved.</small>
										{/if}
									</td>
								</tr>
								{#if editing === s.id}
									<tr class="editor">
										<td colspan="7">
											<form
												id="edit-{s.id}"
												aria-label="Edit {s.title}"
												onsubmit={(event) => save(event, s)}
											>
												<div class="fields">
													<label>
														Name
														<input
															id="edit-{s.id}-title"
															name="title"
															value={s.customTitle ?? ''}
															maxlength="300"
															placeholder={s.sourceTitle ?? s.url}
														/>
													</label>
													<TagInput
														label="Tags"
														name="tags"
														tags={s.tags}
														suggestions={data.tags}
														maxTags={MAX_TAGS}
														maxLength={MAX_TAG_LENGTH}
													/>
												</div>
												<div class="weight">
													<Slider
														label="Weight"
														name="weightStep"
														min={0}
														max={WEIGHT_STEPS.length - 1}
														step={1}
														value={stepIndex(s.weight)}
														format={stepLabel}
													/>
													<p class="hint">
														How much its items count when your stream is ranked for you: trusted
														sources higher, noisy ones lower.
													</p>
												</div>
												<Toggle
													name="paused"
													checked={s.paused}
													label="Paused"
													hint="Hidden from your stream, and not checked unless someone else follows it."
												/>
												<Toggle
													name="fullArticle"
													checked={s.fullArticle}
													label="Always load the full article"
													hint="For feeds that only send a teaser: new items get the article from its page."
												/>
												<Toggle
													name="alwaysShow"
													checked={s.alwaysShow}
													label="Always show"
													hint="Its items skip the AI gate and are never filtered out, such as a favorite podcast whose feed text is a teaser."
												/>
												<Toggle
													name="notify"
													checked={s.notify}
													label="Notify me"
													hint="New items send a push when notifications are limited to chosen sources (Settings → Notifications)."
												/>
												{#if s.type === 'web'}<RecipeSection subscription={s} />{/if}
												<!-- eslint-disable svelte/no-navigation-without-resolve -- external links: the feed and its site, both http(s) only -->
												<dl class="addresses">
													<div>
														<dt>Type</dt>
														<dd>{SOURCE_TYPE_LABELS[s.type]}</dd>
													</div>
													{#if fetchedAddress(s)}
														<div>
															<dt>{ADDRESS_LABELS[s.type] ?? 'Feed'}</dt>
															<dd>
																<a href={fetchedAddress(s)} rel="noopener noreferrer"
																	>{fetchedAddress(s)}</a
																>
															</dd>
														</div>
													{/if}
													{#if s.siteUrl}
														<div>
															<dt>Site</dt>
															<dd>
																<a href={s.siteUrl} rel="noopener noreferrer">{s.siteUrl}</a>
															</dd>
														</div>
													{/if}
												</dl>
												<!-- eslint-enable svelte/no-navigation-without-resolve -->
												<div class="editor-actions">
													<Button
														type="button"
														variant="ghost"
														class="unsubscribe"
														onclick={() => askUnsubscribe(s)}>Unsubscribe…</Button
													>
													<span class="spacer"></span>
													<Button type="button" variant="ghost" onclick={() => closeEditor(s)}
														>Cancel</Button
													>
													<Button loading={saving}>Save</Button>
												</div>
											</form>
										</td>
									</tr>
								{/if}
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<p class="lede">No sources match.</p>
			{/if}
		</section>
	{:else}
		<p class="lede">
			No sources yet. Add one above, or import an OPML file under Import and export.
		</p>
	{/if}
</main>

<Dialog bind:open={confirmOpen} title="Unsubscribe from “{removing?.title}”?">
	<p>Its items leave your stream. Starred items stay. You can follow it again at any time.</p>
	{#snippet actions()}
		<Button onclick={() => (confirmOpen = false)}>Cancel</Button>
		<form onsubmit={unsubscribe}>
			<Button variant="danger">Unsubscribe</Button>
		</form>
	{/snippet}
</Dialog>

<style>
	.list {
		display: grid;
		gap: var(--space-4);
	}

	.summary {
		grid-template-columns: repeat(auto-fit, minmax(7.5rem, 10rem));
	}

	.notice {
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.filters {
		display: grid;
		grid-template-columns: minmax(0, 24rem) minmax(0, 14rem) auto;
		gap: var(--space-4);
		align-items: end;
	}

	.count {
		min-height: 1lh;
		margin-top: calc(var(--space-2) * -1);
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	/* The header is the sort control: the whole cell is the button. */
	th:has(.sort) {
		padding: 0;
	}

	.sort {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		width: 100%;
		min-height: var(--hit);
		padding: 0 var(--space-3);
		font: inherit;
		color: inherit;
		text-align: left;
		white-space: nowrap;
		background: transparent;
		border: 0;
		border-radius: var(--radius-s);
		cursor: pointer;
	}

	.sort:hover,
	.sort.sorted {
		color: var(--ink);
	}

	.sort :global(svg) {
		flex: none;
		width: 14px;
		height: 14px;
	}

	.sort:not(.sorted) :global(svg) {
		opacity: 0;
		transition: opacity var(--duration-fast) var(--ease-out);
	}

	.sort:hover :global(svg),
	.sort:focus-visible :global(svg) {
		opacity: 1;
	}

	td {
		white-space: nowrap;
		color: var(--ink-2);
	}

	td.source {
		white-space: normal;
		min-width: 14rem;
		max-width: 26rem;
	}

	.title {
		display: block;
		color: var(--ink);
		font-weight: var(--weight-medium);
	}

	.paused .title {
		color: var(--ink-2);
	}

	.labels {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin-top: var(--space-2);
	}

	.error {
		display: block;
		margin-top: var(--space-1);
		color: var(--lantern);
	}

	td.actions {
		text-align: right;
		padding-block: var(--space-1);
	}

	.row-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-1);
	}

	/* "Notify me" on: the bell rings and reads as ink, not as the quiet off state. */
	.row-actions :global(.notify.on) {
		color: var(--ink);
	}

	td.actions small {
		display: block;
		max-width: 16rem;
		margin-left: auto;
		white-space: normal;
		text-align: right;
	}

	tr.open td {
		border-bottom-color: transparent;
	}

	tr.editor:hover {
		background: none;
	}

	.editor td {
		padding: 0 0 var(--space-4);
		white-space: normal;
	}

	.editor form {
		display: grid;
		gap: var(--space-4);
		padding: var(--space-4);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
	}

	.fields {
		display: grid;
		align-items: start;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-4);
	}

	.editor :global(.toggle) {
		max-width: 36rem;
	}

	/* The weight slider (SI-538), as wide as the toggles, its hint in their type. */
	.weight {
		display: grid;
		gap: var(--space-1);
		max-width: 36rem;
	}

	.weight .hint {
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.addresses {
		grid-template-columns: 1fr;
		gap: var(--space-2);
	}

	.addresses dd {
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
		overflow-wrap: anywhere;
	}

	.editor-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.spacer {
		flex: 1;
	}

	.editor-actions :global(.unsubscribe) {
		color: var(--ember);
	}

	/* Narrower than a desktop, the table drops columns so the actions stay on screen: the
	   secondary schedule columns with the compact rail (below), on phones the whole schedule. */
	@media (max-width: 1023px) {
		td.source {
			min-width: 0;
			overflow-wrap: anywhere;
		}
	}

	/* With the compact rail (iPad), the secondary schedule columns go; narrower still, the
	   newest item too. */
	@media (max-width: 1279px) {
		.secondary {
			display: none;
		}
	}

	@media (max-width: 1023px) {
		.tertiary {
			display: none;
		}
	}

	@media (max-width: 719px) {
		.wide {
			display: none;
		}

		/* Stacked, so the source keeps the width. */
		.row-actions {
			flex-direction: column;
			align-items: flex-end;
		}

		.filters,
		.fields {
			grid-template-columns: 1fr;
		}

		.editor-actions .spacer {
			display: none;
		}

		.editor-actions {
			flex-direction: column-reverse;
			align-items: stretch;
		}
	}
</style>
