<script lang="ts">
	import { resolve } from '$app/paths';
	import { LayoutDashboard } from '@lucide/svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const settings = dateSettings();
	const BLOCK_NAMES: Record<string, string> = {
		card_list: 'cards',
		story: 'story',
		comparison: 'comparison',
		table: 'table',
		chart: 'chart',
		keyword_cloud: 'keywords'
	};
</script>

<svelte:head><title>Views · Hotaru</title></svelte:head>

<div class="page">
	<header>
		<h1>Views</h1>
		<p>
			Ask the agent to show you something, such as “this week’s top Signal items about AI”, and pin
			the view to keep it here. Or filter the stream and press <em>Pin as view</em>. A pinned view
			shows today’s items each time you open it, and <em>Edit</em> on it changes what it shows.
		</p>
	</header>

	{#if data.views.length}
		<ul class="views" aria-label="Pinned views">
			{#each data.views as view (view.id)}
				<li>
					<Card element="div" interactive>
						<a class="title" href={resolve('/(app)/views/[id]', { id: view.id })}>{view.title}</a>
						<p class="meta">
							{#if view.valid}
								{[...new Set(view.blocks.map((b) => BLOCK_NAMES[b] ?? b))].join(', ')}
							{:else}
								Can’t be shown anymore
							{/if}
							· pinned {shortDate(view.createdAt, settings())}
						</p>
					</Card>
				</li>
			{/each}
		</ul>
	{:else}
		<div class="empty">
			<LayoutDashboard aria-hidden="true" />
			<p>No pinned views yet.</p>
		</div>
	{/if}
</div>

<style>
	.page {
		display: grid;
		gap: var(--space-5);
		max-width: var(--content-max);
		margin: 0 auto;
		padding: var(--space-5) var(--space-5) var(--space-7);
	}

	h1 {
		margin: 0;
		font-size: var(--text-xl);
	}

	header p {
		max-width: var(--measure);
		margin: var(--space-2) 0 0;
		color: var(--ink-2);
	}

	.views {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 18rem), 1fr));
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.title {
		color: var(--ink);
		font-weight: var(--weight-medium);
		text-decoration: none;
	}

	.title::after {
		position: absolute;
		inset: 0;
		content: '';
	}

	.views :global(.card) {
		position: relative;
	}

	.meta {
		margin: var(--space-1) 0 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.empty {
		display: flex;
		gap: var(--space-3);
		align-items: center;
		color: var(--ink-3);
	}

	.empty p {
		margin: 0;
	}

	@media (max-width: 720px) {
		.page {
			padding: var(--space-4) var(--space-4) var(--space-7);
		}
	}
</style>
