<script lang="ts">
	import { resolve } from '$app/paths';
	import { ExternalLink, TrendingDown, TrendingUp } from '@lucide/svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import { usd } from '#lib/money.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { Submission } from '#lib/submit.svelte.ts';
	import ViewChart from '#lib/views/ViewChart.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** Unsubscribing from dead sources, through the API (SI-558): the titles it removed. */
	const cleanup = new Submission<string[]>();

	const stats = $derived(data.stats);
	const count = (n: number) => n.toLocaleString('en-US');
	const percent = (share: number | null) => (share === null ? '—' : `${Math.round(share * 100)}%`);
	const perDay = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });
	/** "Nov 15" from a local date (YYYY-MM-DD); the date is already the user's. */
	const day = (date: string) =>
		new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
			month: 'short',
			day: 'numeric',
			timeZone: 'UTC'
		});
	const when = (date: Date | null) =>
		date
			? date.toLocaleDateString('en-US', {
					year: 'numeric',
					month: 'short',
					day: 'numeric',
					// The page counts days in the user's zone, on the server and in the browser alike.
					timeZone: stats.timeZone
				})
			: 'never';
	/** The stream, narrowed to a keyword (SI-537). */
	const streamOf = (id: string) => `${resolve('/(app)')}?${new URLSearchParams({ keyword: id })}`;
	const labels = $derived(stats.dates.map(day));
	const hours = Array.from({ length: 24 }, (_, h) => `${h}:00`);
	const any = (...series: number[][]) => series.some((s) => s.some((v) => v > 0));

	/** Sources with enough items to compare, by read share. */
	const compared = $derived(stats.sources.activity.filter((s) => s.openedShare !== null));
	// Up to five each, and never the same source in both.
	const ranked = $derived(
		[...compared].sort((a, b) => b.openedShare! - a.openedShare! || b.items - a.items)
	);
	const listed = $derived(Math.min(5, Math.floor(ranked.length / 2)));
	const mostRead = $derived(ranked.slice(0, listed));
	const leastRead = $derived(ranked.slice(-listed).reverse());

	// The clean-up: every dead source is ticked to start with.
	const unticked = new SvelteSet<string>();
	const chosen = $derived(stats.sources.dead.filter((s) => !unticked.has(s.subscriptionId)));
	let confirmOpen = $state(false);

	function toggle(id: string, on: boolean) {
		if (on) unticked.delete(id);
		else unticked.add(id);
	}

	/** The parts that are there, joined with middle dots. */
	const meta = (parts: (string | null | false)[]) => parts.filter(Boolean).join(' · ');

	/** The site to check a broken source against: the one it named, else the feed's homepage. */
	function siteOf(source: { url: string; siteUrl: string | null }): string | null {
		if (source.siteUrl) return source.siteUrl;
		try {
			const home = `${new URL(source.url).origin}/`;
			return home === source.url ? null : home;
		} catch {
			return null;
		}
	}

	const statusLabel = { ok: 'Fine', failing: 'Failing', dead: 'Dead', hibernating: 'Hibernating' };
</script>

{#snippet links(source: { title: string; url: string; siteUrl: string | null })}
	{@const site = siteOf(source)}
	<!-- eslint-disable svelte/no-navigation-without-resolve -- external links: the feed and its site, both http(s) only -->
	<span class="links">
		{#if site}
			<a href={site} target="_blank" rel="noopener noreferrer" aria-label="Site of {source.title}"
				>Site <ExternalLink size={12} aria-hidden="true" /></a
			>
		{/if}
		<a
			href={source.url}
			target="_blank"
			rel="noopener noreferrer"
			aria-label="Feed of {source.title}">Feed <ExternalLink size={12} aria-hidden="true" /></a
		>
	</span>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
{/snippet}

<svelte:head>
	<title>Stats · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Stats</h1>
		<p class="lede">
			Your last {stats.days} days: what came in, what you read, what it was about, and what it cost. Days
			are counted in {stats.timeZone}.
		</p>
	</header>

	<dl class="tiles">
		<div>
			<dt>Arrived</dt>
			<dd>{count(stats.reading.totals.arrived)}</dd>
		</div>
		<div>
			<dt>Opened</dt>
			<dd>{count(stats.reading.totals.opened)}</dd>
		</div>
		<div>
			<dt>Starred</dt>
			<dd>{count(stats.reading.totals.starred)}</dd>
		</div>
		<div>
			<dt>Sources</dt>
			<dd>
				{count(stats.sources.total - stats.sources.paused)}{#if stats.sources.paused}<span
						class="of"
					>
						+ {count(stats.sources.paused)} paused</span
					>{/if}
			</dd>
		</div>
		<div>
			<dt>Fetching fine</dt>
			<dd>{percent(stats.system.fetch.rate)}</dd>
		</div>
		<div>
			<dt>AI this month</dt>
			<dd class:over={stats.system.costs.reached}>
				{usd(stats.system.costs.spentUsd)}<span class="of">
					of {usd(stats.system.costs.budgetUsd)}</span
				>
			</dd>
		</div>
	</dl>

	{#if cleanup.result}
		<p role="status" class="done">
			{#if cleanup.result.length}
				Unsubscribed from {cleanup.result.length === 1
					? `“${cleanup.result[0]}”`
					: `${cleanup.result.length} dead sources`}. Starred items stay.
			{:else}
				Nothing to remove: those sources aren’t dead anymore.
			{/if}
		</p>
	{/if}
	{#if cleanup.message}<p role="alert" class="error">{cleanup.message}</p>{/if}

	<section aria-labelledby="sources-heading">
		<h2 id="sources-heading">Sources</h2>

		{#if stats.sources.dead.length}
			<Card>
				<h3>Dead sources</h3>
				<p class="note">
					These have failed for so long that Hotaru checks them only once a week. Unsubscribe to
					clean up; starred items stay.
				</p>
				<ul class="dead-list">
					{#each stats.sources.dead as source (source.subscriptionId)}
						<li>
							<label>
								<input
									type="checkbox"
									checked={!unticked.has(source.subscriptionId)}
									onchange={(e) => toggle(source.subscriptionId, e.currentTarget.checked)}
								/>
								<span class="source">
									<span class="title">{source.title}</span>
									<span class="meta">
										{meta([
											`Last item ${when(source.lastItemAt)}`,
											source.lastError,
											source.paused && 'paused'
										])}
									</span>
								</span>
							</label>
							{@render links(source)}
						</li>
					{/each}
				</ul>
				<div>
					<Button variant="danger" disabled={!chosen.length} onclick={() => (confirmOpen = true)}>
						Unsubscribe from {chosen.length === stats.sources.dead.length && chosen.length > 1
							? `all ${chosen.length}`
							: count(chosen.length)}
					</Button>
				</div>
			</Card>
		{/if}

		<dl class="statuses">
			{#each ['ok', 'failing', 'hibernating', 'dead'] as const as status (status)}
				<div class={status}>
					<dt>{statusLabel[status]}</dt>
					<dd>{count(stats.sources.byStatus[status])}</dd>
				</div>
			{/each}
		</dl>
		<p class="note">
			Sources you haven’t paused, by how their last fetch went. Hibernating ones work but haven’t
			posted for 90 days.
		</p>
		{#if stats.sources.hibernating.length || stats.sources.failing.length}
			<details>
				<summary>
					{[
						stats.sources.failing.length && `${stats.sources.failing.length} failing`,
						stats.sources.hibernating.length && `${stats.sources.hibernating.length} hibernating`
					]
						.filter(Boolean)
						.join(', ')}
				</summary>
				<ul class="plain">
					{#each [...stats.sources.failing, ...stats.sources.hibernating] as source (source.subscriptionId)}
						<li>
							<span class="title">{source.title}</span>
							<span class="meta">
								{meta([
									statusLabel[source.status],
									`last item ${when(source.lastItemAt)}`,
									source.status === 'failing' && source.lastError
								])}
							</span>
							{@render links(source)}
						</li>
					{/each}
				</ul>
				<p class="note"><a href={resolve('/(app)/sources')}>Edit them under Sources</a></p>
			</details>
		{/if}

		{#if listed > 0}
			<div class="pair">
				<div>
					<h3>Most read</h3>
					<ol class="plain">
						{#each mostRead as source (source.subscriptionId)}
							<li>
								<span class="title">{source.title}</span>
								<span class="figure">{percent(source.openedShare)}</span>
							</li>
						{/each}
					</ol>
				</div>
				<div>
					<h3>Least read</h3>
					<ol class="plain">
						{#each leastRead as source (source.subscriptionId)}
							<li>
								<span class="title">{source.title}</span>
								<span class="figure">{percent(source.openedShare)}</span>
							</li>
						{/each}
					</ol>
				</div>
			</div>
		{/if}
	</section>

	<section aria-labelledby="reading-heading">
		<h2 id="reading-heading">Reading</h2>
		{#if any(stats.reading.arrived, stats.reading.opened, stats.reading.markedRead)}
			<ViewChart
				kind="bar"
				label="Items per day: arrived, opened, marked read"
				{labels}
				series={[
					{ name: 'Arrived', values: stats.reading.arrived },
					{ name: 'Opened', values: stats.reading.opened },
					{ name: 'Marked read', values: stats.reading.markedRead }
				]}
				unit={null}
			/>
			<p class="note">
				Opened: in the reader, on the item’s page or as the original. Marked read: read without
				opening, by scrolling past, with Mark all as read, <kbd>m</kbd> or a rule.
			</p>
		{:else}
			<p class="note">Nothing arrived or was read in the last {stats.days} days.</p>
		{/if}

		{#if any(stats.reading.byHour)}
			<h3>When you read</h3>
			<ViewChart
				kind="bar"
				label="Items opened per hour of the day"
				labels={hours}
				series={[{ name: 'Opened', values: stats.reading.byHour }]}
				unit={null}
			/>
		{/if}

		{#if any(stats.reading.starred)}
			<h3>Starred</h3>
			<ViewChart
				kind="bar"
				label="Items starred per day"
				{labels}
				series={[{ name: 'Starred', values: stats.reading.starred }]}
				unit={null}
			/>
		{/if}
	</section>

	<section aria-labelledby="topics-heading">
		<h2 id="topics-heading">Topics</h2>
		{#if stats.topics.top.length}
			<div class="pair">
				<div>
					<h3>Top keywords</h3>
					<ol class="plain">
						{#each stats.topics.top as keyword (keyword.id)}
							<li>
								<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved in streamOf -->
								<a class="title" href={streamOf(keyword.id)}>{keyword.name}</a>
								<span class="figure">{count(keyword.items)}</span>
							</li>
						{/each}
					</ol>
				</div>
				<div>
					<h3>Trending</h3>
					<p class="note">This week against the week before.</p>
					{#if stats.topics.rising.length || stats.topics.falling.length}
						<ul class="plain">
							{#each stats.topics.rising as keyword (keyword.id)}
								<li>
									<span class="title">{keyword.name}</span>
									<span class="figure up"
										><TrendingUp aria-hidden="true" size={14} />
										{keyword.previous} → {keyword.recent}</span
									>
								</li>
							{/each}
							{#each stats.topics.falling as keyword (keyword.id)}
								<li>
									<span class="title">{keyword.name}</span>
									<span class="figure down"
										><TrendingDown aria-hidden="true" size={14} />
										{keyword.previous} → {keyword.recent}</span
									>
								</li>
							{/each}
						</ul>
					{:else}
						<p class="note">No keyword moved by 3 items or more.</p>
					{/if}
				</div>
			</div>
			{#if stats.topics.topics.length}
				<h3>Topics</h3>
				<ViewChart
					kind="bar"
					label="Items per topic"
					labels={stats.topics.topics.slice(0, 12).map((t) => t.name)}
					series={[{ name: 'Items', values: stats.topics.topics.slice(0, 12).map((t) => t.items) }]}
					unit={null}
				/>
			{/if}
		{:else}
			<p class="note">
				No keywords in the last {stats.days} days. The keywords stage gives them to new items.
			</p>
		{/if}
	</section>

	<section aria-labelledby="system-heading">
		<h2 id="system-heading">System</h2>
		<dl class="tiles">
			<div>
				<dt>Fetching fine</dt>
				<dd>
					{count(stats.system.fetch.healthy)}<span class="of">
						of {count(stats.system.fetch.active)}</span
					>
				</dd>
			</div>
			<div>
				<dt>In the pipeline now</dt>
				<dd>{count(stats.system.pipeline.waiting)}</dd>
			</div>
			<div>
				<dt>Forecast this month</dt>
				<dd class:over={stats.system.costs.forecastUsd > stats.system.costs.budgetUsd}>
					{usd(stats.system.costs.forecastUsd)}
				</dd>
			</div>
		</dl>
		<p class="note">
			Fetching fine: sources whose last fetch worked, now. Hotaru keeps no history of fetches.
		</p>

		{#if any(stats.system.pipeline.done, stats.system.pipeline.skipped, stats.system.pipeline.failed)}
			<h3>AI pipeline</h3>
			<ViewChart
				kind="line"
				label="Items through the AI pipeline per day"
				{labels}
				series={[
					{ name: 'Done', values: stats.system.pipeline.done },
					{ name: 'Skipped', values: stats.system.pipeline.skipped },
					{ name: 'Failed', values: stats.system.pipeline.failed }
				]}
				unit={null}
			/>
			<p class="note">
				Each item’s way through it: <a href={resolve('/(app)/settings/executions')}>Executions</a>
			</p>
		{/if}

		{#if any(stats.system.costs.perDay)}
			<h3>AI spend</h3>
			<ViewChart
				kind="bar"
				label="AI spend per day in US dollars"
				{labels}
				series={[{ name: 'Spend', values: stats.system.costs.perDay }]}
				unit="$"
			/>
		{/if}
		<p class="note">
			Budget and spend by stage and model: <a href={resolve('/(app)/settings/costs')}>Costs</a>
		</p>
	</section>

	<!-- The long per-source table comes last: the charts above are what you scan first. -->
	<section aria-labelledby="every-source-heading">
		<h2 id="every-source-heading">Every source</h2>
		{#if stats.sources.activity.length}
			<div class="table-scroll">
				<table>
					<caption class="note">
						Items that arrived in the last {stats.days} days. Opened: the share you opened. Hype and Signal:
						the share of scored items at 50 or more. Under 5 items: —.
					</caption>
					<thead>
						<tr>
							<th scope="col">Source</th>
							<th scope="col" class="num">Items</th>
							<th scope="col" class="num">Per day</th>
							<th scope="col" class="num">Opened</th>
							<th scope="col" class="num">Starred</th>
							<th scope="col" class="num">Signal</th>
							<th scope="col" class="num">Hype</th>
						</tr>
					</thead>
					<tbody>
						{#each stats.sources.activity as source (source.subscriptionId)}
							<tr>
								<td class="name">
									{source.title}{#if source.status !== 'ok'}<span class={['badge', source.status]}
											>{statusLabel[source.status]}</span
										>{/if}
								</td>
								<td class="num">{count(source.items)}</td>
								<td class="num">{perDay(source.perDay)}</td>
								<td class="num">{percent(source.openedShare)}</td>
								<td class="num">{count(source.starred)}</td>
								<td class="num">{percent(source.signalShare)}</td>
								<td class="num" class:loud={(source.hypeShare ?? 0) >= 0.5}
									>{percent(source.hypeShare)}</td
								>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="note">No items arrived in the last {stats.days} days.</p>
		{/if}
	</section>
</main>

<Dialog
	bind:open={confirmOpen}
	title={chosen.length === 1
		? `Unsubscribe from “${chosen[0]?.title}”?`
		: `Unsubscribe from ${chosen.length} dead sources?`}
>
	{#if chosen.length > 1}
		<ul class="plain">
			{#each chosen as source (source.subscriptionId)}<li>{source.title}</li>{/each}
		</ul>
	{/if}
	<p>Their items leave your stream. Starred items stay. You can follow them again at any time.</p>
	{#snippet actions()}
		<Button onclick={() => (confirmOpen = false)}>Cancel</Button>
		<form
			onsubmit={cleanup.handle(async () => {
				const ids = chosen.map((source) => source.subscriptionId);
				confirmOpen = false;
				unticked.clear();
				return api.unsubscribeDead(ids);
			})}
		>
			<Button variant="danger" loading={cleanup.pending}>Unsubscribe</Button>
		</form>
	{/snippet}
</Dialog>

<style>
	main {
		display: grid;
		gap: var(--space-4);
	}

	section {
		display: grid;
		gap: var(--space-3);
		margin-top: var(--space-4);
	}

	h2 {
		margin: 0;
	}

	h3 {
		margin: var(--space-2) 0 0;
		font-size: var(--text-md);
	}

	.note {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.error {
		color: var(--ember);
	}

	.done {
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-m);
	}

	.tiles,
	.statuses {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
		gap: var(--space-3);
		margin: 0;
	}

	.tiles div,
	.statuses div {
		padding: var(--space-3) var(--space-4);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
	}

	dt {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	dd {
		margin: 0;
		font-size: var(--text-xl);
		font-weight: var(--weight-medium);
		font-variant-numeric: tabular-nums;
	}

	dd.over {
		color: var(--ember);
	}

	.of {
		margin-left: 0.35em;
		color: var(--ink-3);
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
	}

	.statuses .failing dd {
		color: var(--lantern);
	}

	.statuses .dead dd {
		color: var(--ember);
	}

	.dead-list,
	.plain {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.dead-list {
		margin: var(--space-3) 0;
	}

	.dead-list li {
		display: flex;
		flex-wrap: wrap;
		align-items: start;
		justify-content: space-between;
		gap: var(--space-1) var(--space-3);
	}

	.dead-list label {
		display: flex;
		flex: 1 1 16rem;
		align-items: start;
		gap: var(--space-3);
		cursor: pointer;
	}

	.links {
		display: inline-flex;
		flex-shrink: 0;
		gap: var(--space-3);
		font-size: var(--text-sm);
	}

	.links a {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
	}

	.dead-list input {
		margin-top: 0.3em;
	}

	.source {
		display: grid;
		min-width: 0;
	}

	.title {
		overflow-wrap: anywhere;
	}

	.meta {
		color: var(--ink-3);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.plain li {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: var(--space-1) var(--space-3);
	}

	.figure {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		color: var(--ink-2);
		font-variant-numeric: tabular-nums;
	}

	.figure.up {
		color: var(--firefly-line);
	}

	.figure.down {
		color: var(--ink-3);
	}

	.pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
		gap: var(--space-5);
	}

	details summary {
		color: var(--ink-2);
		cursor: pointer;
	}

	details .plain {
		margin: var(--space-3) 0;
	}

	caption {
		margin-bottom: var(--space-2);
		text-align: left;
	}

	td {
		color: var(--ink-2);
	}

	td.name {
		color: var(--ink);
	}

	td.loud {
		color: var(--lantern);
	}

	.badge {
		margin-left: var(--space-2);
		padding: 0 var(--space-2);
		color: var(--ink-3);
		font-size: var(--text-xs);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-full);
	}

	.badge.dead {
		color: var(--ember);
	}

	.badge.failing {
		color: var(--lantern);
	}

	.num {
		text-align: right;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
</style>
