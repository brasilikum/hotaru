<script lang="ts">
	import { resolve } from '$app/paths';
	import Card from '#lib/components/ui/Card.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const names = { signal: 'Signal', facts: 'Facts', hype: 'Hype' } as const;
	const rate = (value: number | null) => (value === null ? '–' : `${Math.round(value * 100)} %`);
	const score = (value: number | null) => (value === null ? 'no score' : Math.round(value * 100));
	const labelsHref = resolve('/(app)/settings/labels');
</script>

<svelte:head>
	<title>Labels · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Labels</h1>
		<p class="lede">
			Mark an item Signal, Facts or Hype with the score buttons on its card or in the reader. A
			labeled item is your verdict on all three: a label you set says yes, one you leave off says
			no. The AI says yes at a score of 50 or more. Where the two differ, the item is listed here.
		</p>
	</header>

	<Card>
		<h2>How often the AI agrees with you</h2>
		{#if data.agreement.labeled}
			<dl class="agreement">
				<div>
					<dt>All labels</dt>
					<dd>
						<strong>{rate(data.agreement.overall.rate)}</strong>
						<span class="note"
							>{data.agreement.overall.agree} of {data.agreement.overall.total}</span
						>
					</dd>
				</div>
				{#each Object.entries(names) as [key, name] (key)}
					{@const part = data.agreement.byLabel[key as keyof typeof names]}
					<div>
						<dt>{name}</dt>
						<dd>
							<strong>{rate(part.rate)}</strong>
							<span class="note">{part.agree} of {part.total}</span>
						</dd>
					</div>
				{/each}
			</dl>
			<p class="note">
				Over {data.agreement.labeled} labeled item{data.agreement.labeled === 1 ? '' : 's'}. Items
				without scores have nothing to compare.
			</p>
		{:else}
			<p class="note">No labels yet. Label a few items, and the rate shows here.</p>
		{/if}
	</Card>

	<section aria-labelledby="disagreements">
		<h2 id="disagreements">Disagreements</h2>
		{#if data.items.length}
			<ul class="items">
				{#each data.items as item (item.itemId)}
					<li>
						<p class="source">{item.sourceTitle}</p>
						<a href={resolve('/(app)/items/[id]', { id: item.itemId })}>{item.title}</a>
						<ul class="verdicts">
							{#each item.verdicts as verdict (verdict.label)}
								<li class={{ differs: verdict.agrees === false }}>
									<span class="name">{names[verdict.label]}</span>
									You: {verdict.mine ? 'yes' : 'no'} · AI: {score(verdict.ai)}
								</li>
							{/each}
						</ul>
					</li>
				{/each}
			</ul>
			{#if data.next}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved, plus a query -->
				<a class="more" href="{labelsHref}?after={data.next}">Older disagreements</a>
			{/if}
		{:else}
			<p class="note">
				{data.paged ? 'No older disagreements.' : 'None: the AI agrees with every label you set.'}
			</p>
		{/if}
	</section>
</main>

<style>
	main {
		display: grid;
		gap: var(--space-5);
	}

	h2 {
		margin-bottom: var(--space-3);
	}

	.note {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.agreement {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
		gap: var(--space-4);
		margin: 0 0 var(--space-3);
	}

	dt {
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	dd {
		display: grid;
		margin: 0;
	}

	strong {
		font-size: var(--text-xl);
		font-variant-numeric: tabular-nums;
	}

	.items {
		display: grid;
		gap: var(--space-4);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.items > li {
		display: grid;
		gap: var(--space-1);
		padding-bottom: var(--space-4);
		border-bottom: 1px solid var(--line);
	}

	.source {
		font-size: var(--text-xs);
		color: var(--ink-3);
	}

	.items a {
		color: var(--ink);
		font-weight: var(--weight-medium);
		text-decoration: none;
	}

	.items a:hover {
		text-decoration: underline;
	}

	.verdicts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-4);
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
		color: var(--ink-3);
	}

	.name {
		color: var(--ink-2);
	}

	/* Where you and the AI differ. */
	.differs {
		color: var(--ember);
	}

	.differs .name {
		color: var(--ember);
		font-weight: var(--weight-semibold);
	}

	.more {
		display: inline-block;
		margin-top: var(--space-4);
	}
</style>
