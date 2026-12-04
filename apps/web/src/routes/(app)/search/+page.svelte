<!--
	Full-text search over everything in the user's stream (SI-530). The URL holds the search, so
	it can be bookmarked and the back button returns to it; results come from /api/v1/search as
	the user types.
-->
<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { SearchOptions, SearchResult } from '@hotaru/sdk';
	import { MessageSquareQuote, Star } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import { sendToChat } from '#lib/agent/quote.svelte.ts';
	import { usePageShortcuts } from '#lib/shortcuts.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { itemTime } from '#lib/dates.ts';
	import SourceIcon from '#lib/stream/SourceIcon.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { clock } from '#lib/time.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const dates = dateSettings();

	/** Waits this long after the last key press before searching. */
	const TYPING_PAUSE_MS = 250;
	const PAGE_SIZE = 30;
	const placeholder = 'Words, "a phrase", -without';

	type ReadState = 'any' | 'unread' | 'read' | 'starred';
	type Kind = 'any' | 'article' | 'video';
	type Sort = 'relevance' | 'newest';

	const pick = <T extends string>(value: string | null, allowed: readonly T[], fallback: T) =>
		allowed.includes(value as T) ? (value as T) : fallback;

	// The form starts empty and takes the URL's search on mount (fromUrl()).
	let q = $state('');
	let source = $state('');
	let kind = $state<Kind>('any');
	let readState = $state<ReadState>('any');
	let from = $state('');
	let to = $state('');
	let sort = $state<Sort>('relevance');

	/**
	 * Reads the search from the browser's address. Not from page.url: after a shallow
	 * replaceState, coming back to this page (Escape in the reader) can hand over the URL the page
	 * was first opened with.
	 */
	function fromUrl() {
		const params = new URL(location.href).searchParams;
		q = params.get('q') ?? '';
		source = params.get('source') ?? '';
		kind = pick(params.get('type'), ['any', 'article', 'video'], 'any');
		readState = pick(params.get('state'), ['any', 'unread', 'read', 'starred'], 'any');
		from = params.get('from') ?? '';
		to = params.get('to') ?? '';
		sort = pick(params.get('sort'), ['relevance', 'newest'], 'relevance');
	}

	let results = $state<SearchResult[]>([]);
	let nextOffset = $state<number | null>(null);
	let loading = $state(false);
	let error = $state<string | null>(null);
	/** The words the shown results are for; null before the first search. */
	let searched = $state<string | null>(null);
	let input = $state<HTMLInputElement>();

	/** A date field's day, from midnight in the browser's time zone. */
	const startOf = (day: string) => (day ? new Date(`${day}T00:00`) : undefined);
	const dayAfter = (day: string) => {
		const date = startOf(day);
		date?.setDate(date.getDate() + 1);
		return date;
	};

	const options = (): SearchOptions => ({
		q: q.trim(),
		source: source || undefined,
		type: kind === 'any' ? undefined : kind,
		read: readState === 'unread' ? false : readState === 'read' ? true : undefined,
		starred: readState === 'starred' ? true : undefined,
		from: startOf(from),
		// The "to" day counts in full.
		to: dayAfter(to),
		sort,
		limit: PAGE_SIZE
	});

	/** Keeps the URL in step with the form, without a navigation. */
	function syncUrl() {
		const url = new URL(location.href);
		const set = (key: string, value: string, empty = '') =>
			value && value !== empty ? url.searchParams.set(key, value) : url.searchParams.delete(key);
		set('q', q.trim());
		set('source', source);
		set('type', kind, 'any');
		set('state', readState, 'any');
		set('from', from);
		set('to', to);
		set('sort', sort, 'relevance');
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- this page's own URL, new query
		if (url.href !== location.href) replaceState(url, page.state);
	}

	/** Answers that arrive after a newer search started are dropped. */
	let generation = 0;

	async function search() {
		syncUrl();
		const current = ++generation;
		const query = options();
		if (!query.q) {
			results = [];
			nextOffset = null;
			searched = null;
			loading = false;
			error = null;
			return;
		}
		loading = true;
		try {
			const page = await api.search(query);
			if (current !== generation) return;
			results = page.results;
			nextOffset = page.nextOffset;
			searched = query.q;
			error = null;
		} catch {
			if (current === generation) error = 'Couldn’t search. Check the connection and try again.';
		} finally {
			if (current === generation) loading = false;
		}
	}

	async function loadMore() {
		if (nextOffset === null || loading) return;
		const current = generation;
		loading = true;
		try {
			const page = await api.search({ ...options(), offset: nextOffset });
			if (current !== generation) return;
			results.push(...page.results);
			nextOffset = page.nextOffset;
		} catch {
			error = 'Couldn’t load more results. Try again.';
		} finally {
			if (current === generation) loading = false;
		}
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	function typed() {
		clearTimeout(timer);
		timer = setTimeout(search, TYPING_PAUSE_MS);
	}

	usePageShortcuts(() => [
		{
			key: '/',
			label: 'Search (focus the field)',
			run: () => {
				input?.focus();
				input?.select();
			}
		}
	]);

	onMount(() => {
		fromUrl();
		input?.focus();
		if (q.trim()) void search();
		return () => clearTimeout(timer);
	});

	const itemHref = (id: string) => resolve('/(app)/items/[id]', { id });

	const filtered = $derived(Boolean(source || kind !== 'any' || readState !== 'any' || from || to));

	function clearFilters() {
		source = '';
		kind = 'any';
		readState = 'any';
		from = '';
		to = '';
		void search();
	}

	const status = $derived.by(() => {
		if (searched === null) return '';
		if (!results.length) return 'Nothing found.';
		const more = nextOffset !== null ? '+' : '';
		return `${results.length}${more} ${results.length === 1 ? 'result' : 'results'}`;
	});
</script>

<svelte:head>
	<title>{q.trim() ? `${q.trim()} · Search` : 'Search'} · Hotaru</title>
</svelte:head>

<main class="search-page">
	<header class="page-head">
		<h1>Search</h1>
		<p class="lede">
			Everything in your stream, read or not, from every source you follow or followed.
		</p>
	</header>

	<form
		class="form"
		role="search"
		onsubmit={(event) => {
			event.preventDefault();
			clearTimeout(timer);
			void search();
		}}
	>
		<label class="query">
			Search for
			<input
				bind:this={input}
				type="search"
				name="q"
				bind:value={q}
				oninput={typed}
				{placeholder}
				autocomplete="off"
				spellcheck="false"
				enterkeyhint="search"
			/>
		</label>

		<div class="filters">
			<label>
				Source
				<select bind:value={source} onchange={search}>
					<option value="">All sources</option>
					{#each data.sources as s (s.id)}<option value={s.id}>{s.title}</option>{/each}
				</select>
			</label>
			<label>
				Kind
				<select bind:value={kind} onchange={search}>
					<option value="any">Articles and videos</option>
					<option value="article">Articles</option>
					<option value="video">Videos</option>
				</select>
			</label>
			<label>
				State
				<select bind:value={readState} onchange={search}>
					<option value="any">Read or unread</option>
					<option value="unread">Unread</option>
					<option value="read">Read</option>
					<option value="starred">Starred</option>
				</select>
			</label>
			<label>
				From
				<input type="date" bind:value={from} max={to || undefined} onchange={search} />
			</label>
			<label>
				To
				<input type="date" bind:value={to} min={from || undefined} onchange={search} />
			</label>
			<label>
				Order
				<select bind:value={sort} onchange={search}>
					<option value="relevance">Best match</option>
					<option value="newest">Newest first</option>
				</select>
			</label>
		</div>
	</form>

	<div class="status-row">
		<p class="status" role="status">{loading && !results.length ? 'Searching…' : status}</p>
		{#if filtered}
			<Button variant="ghost" size="sm" onclick={clearFilters}>Clear filters</Button>
		{/if}
	</div>

	{#if error}<p role="alert">{error}</p>{/if}

	{#if results.length}
		<ol class="results" aria-label="Search results">
			{#each results as result (result.itemId)}
				{@const time = itemTime(result, clock.now, dates())}
				<li>
					<article class={['result', { read: result.readAt }]} aria-labelledby="r-{result.itemId}">
						<p class="meta">
							<SourceIcon
								title={result.sourceTitle}
								siteUrl={result.sourceSiteUrl}
								itemUrl={result.url}
							/>
							<span class="source">{result.sourceTitle}</span>
							<span aria-hidden="true">·</span>
							<time datetime={result.publishedAt} title={time.title}>{time.text}</time>
							{#if result.starredAt}
								<Star class="starred" aria-label="Starred" />
							{/if}
							<button
								class="quote"
								aria-label="Send to chat: {result.title}"
								title="Send to chat"
								onclick={() => sendToChat(result)}
							>
								<MessageSquareQuote aria-hidden="true" />
							</button>
							{#if result.mutedBy}
								<a
									class="gated"
									href={resolve('/(app)/settings/filters')}
									title="A filter rule keeps it out of the stream">Muted by {result.mutedByName}</a
								>
							{:else if result.gate === 'filtered' && !result.alwaysShow}
								<span class="gated" title="The AI gate filtered it out of the stream"
									>Filtered out</span
								>
							{/if}
						</p>
						<h2 id="r-{result.itemId}">
							<a href={itemHref(result.itemId)}
								>{#each result.titleParts as part, i (i)}{#if part.match}<mark>{part.text}</mark
										>{:else}{part.text}{/if}{/each}</a
							>
						</h2>
						{#if result.snippet.length}
							<p class="snippet">
								{#each result.snippet as part, i (i)}{#if part.match}<mark>{part.text}</mark
										>{:else}{part.text}{/if}{/each}
							</p>
						{/if}
					</article>
				</li>
			{/each}
		</ol>
		<div class="end">
			{#if nextOffset !== null}
				<Button variant="ghost" {loading} onclick={loadMore}>More results</Button>
			{:else}
				<p>That’s every match.</p>
			{/if}
		</div>
	{:else if searched !== null && !loading}
		<section class="empty">
			<h2>Nothing found for “{searched}”</h2>
			<p>
				Check the spelling, use fewer words{filtered ? ', or clear the filters' : ''}. The end of
				the last word matches as you type; put <kbd>*</kbd> after another word to match its start too.
			</p>
		</section>
	{:else if searched === null}
		<section class="empty">
			<h2>How to search</h2>
			<dl class="syntax">
				<div>
					<dt><code>svelte runes</code></dt>
					<dd>Items with both words</dd>
				</div>
				<div>
					<dt><code>"server side"</code></dt>
					<dd>The exact phrase</dd>
				</div>
				<div>
					<dt><code>rust -game</code></dt>
					<dd>Without a word</dd>
				</div>
				<div>
					<dt><code>type*</code></dt>
					<dd>Words that start with it</dd>
				</div>
				<div>
					<dt><code>title:svelte</code></dt>
					<dd>
						Only in the title; also <code>author:</code>, <code>source:</code>, <code>body:</code>
					</dd>
				</div>
			</dl>
			<p>Press <kbd>/</kbd> anywhere to come here.</p>
		</section>
	{/if}
</main>

<style>
	.search-page {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-5);
		width: 100%;
		max-width: 44rem;
		margin-inline: auto;
	}

	.form {
		display: grid;
		gap: var(--space-4);
	}

	.query input {
		min-height: 52px;
		font-size: var(--text-md);
	}

	.filters {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: var(--space-3);
	}

	/* Grid items default to min-width: auto, so a wide field would push past its column. */
	.filters label {
		min-width: 0;
	}

	.filters select,
	.filters input {
		font-size: var(--text-sm);
	}

	.status-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: 36px;
		/* Close to the form above and the results below. */
		margin-block: calc(var(--space-3) * -1);
	}

	.status {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.results {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.result {
		display: grid;
		gap: var(--space-2);
		padding: var(--space-4) var(--space-5);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
	}

	.result:hover {
		border-color: var(--line-strong);
	}

	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.source {
		color: var(--ink-2);
		font-weight: var(--weight-medium);
	}

	/* Found in search, though the gate left it out of the stream (SI-539). */
	.gated {
		padding: 0 var(--space-2);
		font-size: var(--text-xs);
		color: var(--ink-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-s);
		white-space: nowrap;
	}

	a.gated {
		text-decoration: none;
	}

	a.gated:hover {
		color: var(--ink);
		border-color: var(--line-strong);
	}

	/* Send to chat (SI-550): quiet, at the end of the line. */
	.quote {
		display: inline-grid;
		place-items: center;
		width: 28px;
		height: 28px;
		margin-left: auto;
		padding: 0;
		color: var(--ink-3);
		background: none;
		border: 0;
		border-radius: var(--radius-m);
		cursor: pointer;
	}

	.quote:hover,
	.quote:focus-visible {
		color: var(--ink);
		background: var(--night-3);
	}

	.quote :global(svg) {
		width: 16px;
		height: 16px;
	}

	.meta :global(.starred) {
		width: 14px;
		height: 14px;
		color: var(--firefly-line);
		fill: currentColor;
	}

	h2 {
		font-size: var(--text-md);
		line-height: var(--leading-tight);
	}

	/* Only the line toggles, so the colour never starts from the ink (SI-582). */
	h2 a {
		color: var(--ink);
		text-decoration-line: none;
		text-decoration-color: var(--line-strong);
		text-underline-offset: 3px;
	}

	h2 a:hover {
		text-decoration-line: underline;
	}

	/* Read results fall back into the dark, like read cards in the stream. */
	.result.read h2 a {
		color: var(--ink-2);
	}

	.snippet {
		color: var(--ink-2);
		font-size: var(--text-sm);
		line-height: var(--leading-normal);
	}

	mark {
		padding: 0 0.1em;
		color: var(--firefly-line);
		background: var(--firefly-soft);
		border-radius: 3px;
	}

	.end {
		display: grid;
		place-items: center;
		min-height: 5rem;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.empty {
		display: grid;
		justify-items: start;
		gap: var(--space-3);
		color: var(--ink-2);
	}

	.empty p {
		max-width: var(--measure);
	}

	/* A two-column table, not the global stat grid for <dl>. */
	.syntax {
		grid-template-columns: max-content minmax(0, 1fr);
		gap: var(--space-2) var(--space-5);
		align-items: baseline;
	}

	.syntax div {
		display: contents;
	}

	.syntax dd {
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
		color: var(--ink-2);
	}

	@media (max-width: 719px) {
		.filters {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}

		.result {
			padding: var(--space-3) var(--space-4);
		}

		.syntax {
			grid-template-columns: minmax(0, 1fr);
			row-gap: var(--space-1);
		}

		.syntax dd {
			margin-bottom: var(--space-2);
		}
	}
</style>
