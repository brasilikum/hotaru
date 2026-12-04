<!--
	@component
	A view the agent showed, or one you pinned (SI-548), from its fixed blocks: card list, story,
	comparison, table, chart and keyword cloud. Every value is shown as text, never as HTML. A view
	whose spec doesn't pass the check shows why instead. docs/views.md
-->
<script lang="ts">
	import type { ResolvedView, ViewCard as Card } from '@hotaru/sdk';
	import { resolve } from '$app/paths';
	import { TriangleAlert } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import ViewCard from './ViewCard.svelte';
	import ViewChart from './ViewChart.svelte';

	type Props = {
		/** Null when the spec didn't pass the check. */
		view: ResolvedView | null;
		/** What's wrong with the spec. */
		problems?: string[];
		/** The title, when there's no view to take it from. */
		title: string;
		/** Buttons next to the title: Pin, Unpin. */
		actions?: Snippet;
		/** A line under the title: where the view came from. */
		note?: Snippet;
		/** Between the title and the blocks: the form that edits a pinned view. */
		editor?: Snippet;
	};

	let { view, problems = [], title, actions, note, editor }: Props = $props();

	const settings = dateSettings();
	const pct = (n: number | null) => (n === null ? '—' : String(Math.round(n * 100)));

	/** Font size of a keyword in the cloud, by how many items have it: 0.85rem … 1.9rem. */
	function cloudSize(count: number, most: number) {
		return `${(0.85 + 1.05 * Math.sqrt(count / Math.max(1, most))).toFixed(2)}rem`;
	}

	const comparisonRows: { label: string; value: (card: Card) => string }[] = [
		{ label: 'Source', value: (c) => c.sourceTitle },
		{ label: 'Published', value: (c) => shortDate(c.publishedAt, settings()) },
		{ label: 'Signal', value: (c) => pct(c.signal) },
		{ label: 'Facts', value: (c) => pct(c.facts) },
		{ label: 'Hype', value: (c) => pct(c.hype) },
		{ label: 'Sources', value: (c) => String(c.storySize) },
		{ label: 'Keywords', value: (c) => c.keywords.join(', ') || '—' },
		{ label: 'Summary', value: (c) => c.summary ?? '—' }
	];
</script>

<div class="view">
	<header>
		<div>
			<h1>{view?.title ?? title}</h1>
			{@render note?.()}
		</div>
		{#if actions}<div class="actions">{@render actions()}</div>{/if}
	</header>
	{@render editor?.()}

	{#if !view}
		<div class="invalid" role="alert">
			<TriangleAlert aria-hidden="true" />
			<div>
				<p>This view can’t be shown: its spec isn’t valid.</p>
				{#if problems.length}
					<ul>
						{#each problems as problem, index (index)}<li><code>{problem}</code></li>{/each}
					</ul>
				{/if}
			</div>
		</div>
	{:else}
		{#each view.blocks as block, index (index)}
			<section class="block {block.type}" aria-label={block.title ?? undefined}>
				{#if block.title}<h2>{block.title}</h2>{/if}
				{#if block.error}<p class="error">{block.error}</p>{/if}

				{#if block.type === 'card_list'}
					{#if block.matched}
						<p class="hint">
							{#if 'keyword' in block.matched}
								Items with the keyword <b>{block.matched.keyword}</b>
							{:else}
								Items that mention <b>{block.matched.search}</b>
							{/if}
						</p>
					{/if}
					{#if block.items.length}
						<ol class="cards">
							{#each block.items as item (item.itemId)}<li><ViewCard {item} /></li>{/each}
						</ol>
					{:else if !block.error}
						<p class="empty">No items match.</p>
					{/if}
				{:else if block.type === 'story'}
					{#if block.lead}
						<ViewCard item={block.lead} />
						{#if block.coverage.length}
							<h3 class="sub">Also covered by</h3>
							<ol class="coverage">
								{#each block.coverage as member (member.itemId)}
									<li>
										<span class="source">{member.sourceTitle}</span>
										<a href={resolve('/(app)/items/[id]', { id: member.itemId })}>{member.title}</a>
										<time datetime={member.publishedAt}
											>{shortDate(member.publishedAt, settings())}</time
										>
									</li>
								{/each}
							</ol>
						{:else}
							<p class="empty">No other source reported this story.</p>
						{/if}
					{/if}
				{:else if block.type === 'comparison'}
					{#if block.items.length}
						<div class="scroll">
							<table class="compare">
								<thead>
									<tr>
										<td></td>
										{#each block.items as item (item.itemId)}
											<th scope="col">
												<a href={resolve('/(app)/items/[id]', { id: item.itemId })}>{item.title}</a>
											</th>
										{/each}
									</tr>
								</thead>
								<tbody>
									{#each comparisonRows as row (row.label)}
										<tr>
											<th scope="row">{row.label}</th>
											{#each block.items as item (item.itemId)}<td>{row.value(item)}</td>{/each}
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				{:else if block.type === 'table'}
					<div class="scroll">
						<table class="data">
							<thead>
								<tr>
									{#each block.columns as column, c (c)}
										<th
											scope="col"
											class={{
												number:
													block.rows.length > 0 &&
													block.rows.every((row) => typeof row[c] === 'number')
											}}>{column}</th
										>
									{/each}
								</tr>
							</thead>
							<tbody>
								{#each block.rows as row, r (r)}
									<tr>
										{#each row as cell, c (c)}
											<td class={{ number: typeof cell === 'number' }}>
												{typeof cell === 'number' ? cell.toLocaleString() : cell}
											</td>
										{/each}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
					{#if !block.rows.length}<p class="empty">No rows.</p>{/if}
				{:else if block.type === 'chart'}
					<ViewChart
						kind={block.kind}
						labels={block.labels}
						series={block.series}
						unit={block.unit}
						label={block.title ?? view.title}
					/>
				{:else if block.type === 'keyword_cloud'}
					{@const most = Math.max(1, ...block.keywords.map((k) => k.itemCount))}
					<ul class="cloud">
						{#each block.keywords as keyword (keyword.name)}
							<li
								class={{
									up: keyword.weight > 0,
									down: keyword.weight < 0,
									paused: keyword.paused
								}}
								style:font-size={cloudSize(keyword.itemCount, most)}
								title="{keyword.itemCount} items, weight {keyword.weight > 0
									? '+'
									: ''}{keyword.weight}{keyword.paused ? ', paused' : ''}"
							>
								{keyword.name}
							</li>
						{/each}
					</ul>
					{#if block.keywords.length}
						<p class="hint">
							Larger: on more items. <span class="up">Green</span>: you want more of it,
							<span class="down">red</span>: less.
						</p>
					{/if}
				{/if}
			</section>
		{/each}
	{/if}
</div>

<style>
	.view {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-6);
		max-width: var(--content-max);
		margin: 0 auto;
		padding: var(--space-5) var(--space-5) var(--space-7);
	}

	header {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3);
	}

	h1 {
		margin: 0;
		font-size: var(--text-xl);
		line-height: var(--leading-tight);
	}

	.actions {
		display: flex;
		gap: var(--space-2);
	}

	.block {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-3);
	}

	h2 {
		margin: 0;
		font-size: var(--text-md);
	}

	.sub {
		margin: var(--space-2) 0 0;
		color: var(--ink-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}

	.hint,
	.empty {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.hint b {
		color: var(--ink-2);
		font-weight: var(--weight-medium);
	}

	.error {
		margin: 0;
		color: var(--lantern);
		font-size: var(--text-sm);
	}

	.invalid {
		display: flex;
		gap: var(--space-3);
		padding: var(--space-4);
		color: var(--ink);
		background: var(--ember-soft);
		border: 1px solid var(--ember);
		border-radius: var(--radius-m);
	}

	.invalid :global(svg) {
		flex: none;
		color: var(--ember);
	}

	.invalid p {
		margin: 0;
	}

	.invalid ul {
		margin: var(--space-2) 0 0;
		padding-left: var(--space-4);
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.cards {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 22rem), 1fr));
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.coverage {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
	}

	.coverage li {
		display: grid;
		grid-template-columns: minmax(6rem, 10rem) minmax(0, 1fr) auto;
		gap: var(--space-3);
		align-items: baseline;
	}

	.coverage .source,
	.coverage time {
		color: var(--ink-3);
	}

	.coverage a,
	.compare a {
		color: var(--ink);
	}

	.scroll {
		overflow-x: auto;
	}

	table {
		border-collapse: collapse;
		font-size: var(--text-sm);
	}

	.data {
		min-width: 100%;
	}

	th,
	td {
		padding: var(--space-2) var(--space-3);
		text-align: left;
		vertical-align: top;
		border-bottom: 1px solid var(--line);
	}

	thead th {
		color: var(--ink-2);
		font-weight: var(--weight-medium);
	}

	th[scope='row'] {
		color: var(--ink-3);
		font-weight: var(--weight-regular);
		white-space: nowrap;
	}

	.number {
		font-variant-numeric: tabular-nums;
		text-align: right;
	}

	.compare th[scope='col'] {
		min-width: 12rem;
		max-width: 20rem;
	}

	.compare td {
		max-width: 20rem;
		color: var(--ink-2);
	}

	.cloud {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-4);
		align-items: baseline;
		margin: 0;
		padding: 0;
		color: var(--ink-2);
		line-height: var(--leading-tight);
		list-style: none;
	}

	.up {
		color: var(--chart-1);
	}

	.down {
		color: var(--chart-3);
	}

	.cloud .paused {
		color: var(--ink-3);
		text-decoration: line-through;
	}

	@media (max-width: 720px) {
		.view {
			padding: var(--space-4) var(--space-4) var(--space-7);
		}

		.coverage li {
			grid-template-columns: minmax(0, 1fr) auto;
		}

		.coverage .source {
			grid-column: 1 / -1;
		}
	}
</style>
