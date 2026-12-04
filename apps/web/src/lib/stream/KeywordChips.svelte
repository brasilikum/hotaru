<!--
	@component
	An item's keywords (SI-537), each a link to the stream filtered by it. A keyword the user wants
	more of glows, one they want less of is ember, a paused one is quiet. The weight is in the
	title, for the curious.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import type { StreamItem } from '@hotaru/sdk';

	type Props = {
		keywords: StreamItem['keywords'];
		/** Show at most this many, most wanted first. */
		limit?: number;
	};

	let { keywords, limit = Infinity }: Props = $props();

	const shown = $derived(keywords.slice(0, limit));
	const href = (id: string) => `${resolve('/(app)')}?${new URLSearchParams({ keyword: id })}`;
	const weightText = (weight: number) => (weight > 0 ? `+${weight}` : String(weight));
	const tone = (k: StreamItem['keywords'][number]) =>
		k.paused ? 'paused' : k.weight > 0 ? 'more' : k.weight < 0 ? 'less' : 'neutral';
</script>

{#if shown.length}
	<ul class="keywords" aria-label="Keywords">
		{#each shown as keyword (keyword.id)}
			<li>
				<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved in href() -->
				<a
					href={href(keyword.id)}
					class={['keyword', tone(keyword)]}
					title={keyword.paused
						? `${keyword.name}: paused`
						: `${keyword.name}: weight ${weightText(keyword.weight)}. Show the items about it.`}
					>{keyword.name}</a
				>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</li>
		{/each}
	</ul>
{/if}

<style>
	.keywords {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	/* Above a card's stretched reader link, like the card's actions. */
	.keyword {
		position: relative;
		z-index: 1;
		--keyword-fg: var(--ink-2);
		--keyword-bg: var(--night-3);
		display: inline-flex;
		align-items: center;
		height: 1.5rem;
		padding: 0 0.55rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		line-height: 1;
		white-space: nowrap;
		color: var(--keyword-fg);
		background: var(--keyword-bg);
		border-radius: var(--radius-full);
		text-decoration: none;
	}

	.keyword:hover,
	.keyword:focus-visible {
		color: var(--ink);
	}

	.more {
		--keyword-fg: var(--firefly-line);
		--keyword-bg: var(--firefly-soft);
	}

	.less {
		--keyword-fg: var(--ember);
		--keyword-bg: var(--ember-soft);
	}

	.paused {
		--keyword-fg: var(--ink-3);
		--keyword-bg: transparent;
		box-shadow: inset 0 0 0 1px var(--line-strong);
		text-decoration: line-through;
	}
</style>
