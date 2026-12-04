<!--
	@component
	An item in a view the agent showed (SI-548): a small image, the title (to the reader), the source
	and date, the summary and the scores. Everything comes from the reader's stream, never from the
	agent's spec. docs/views.md
-->
<script lang="ts">
	import type { ViewCard } from '@hotaru/sdk';
	import { resolve } from '$app/paths';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import ScoreBars from '#lib/stream/ScoreBars.svelte';
	import { cachedImageSrc } from '#lib/stream/stream.svelte.ts';

	type Props = { item: ViewCard };

	let { item }: Props = $props();

	const settings = dateSettings();
	let imageFailed = $state(false);
	const image = $derived(item.image && !imageFailed ? cachedImageSrc(item.itemId) : null);
</script>

<article class={['card', { read: item.read, 'with-image': image }]}>
	{#if image}
		<img
			src={image}
			alt=""
			loading="lazy"
			decoding="async"
			width="96"
			height="72"
			onerror={() => (imageFailed = true)}
		/>
	{/if}
	<div class="body">
		<h3><a href={resolve('/(app)/items/[id]', { id: item.itemId })}>{item.title}</a></h3>
		<p class="meta">
			<span>{item.sourceTitle}</span>
			<span aria-hidden="true">·</span>
			<time datetime={item.publishedAt}>{shortDate(item.publishedAt, settings())}</time>
			{#if item.storySize > 1}
				<span aria-hidden="true">·</span>
				<span>{item.storySize} sources</span>
			{/if}
		</p>
		{#if item.summary}<p class="summary">{item.summary}</p>{/if}
		<ScoreBars item={{ signal: item.signal, facts: item.facts, hype: item.hype, labels: [] }} />
	</div>
</article>

<style>
	.card {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-3);
		padding: var(--space-3);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
	}

	.with-image {
		grid-template-columns: 96px minmax(0, 1fr);
	}

	img {
		width: 96px;
		height: 72px;
		object-fit: cover;
		border-radius: var(--radius-s);
		background: var(--night-3);
	}

	.body {
		display: grid;
		gap: var(--space-1);
		min-width: 0;
	}

	h3 {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--weight-medium);
		line-height: var(--leading-tight);
	}

	h3 a {
		color: var(--ink);
		text-decoration: none;
	}

	h3 a:hover,
	h3 a:focus-visible {
		text-decoration: underline;
	}

	.read h3 a {
		color: var(--ink-2);
	}

	.meta {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-xs);
	}

	.summary {
		display: -webkit-box;
		margin: 0;
		overflow: hidden;
		color: var(--ink-2);
		font-size: var(--text-sm);
		line-height: var(--leading-normal);
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
	}

	@media (max-width: 480px) {
		.with-image {
			grid-template-columns: 72px minmax(0, 1fr);
		}

		img {
			width: 72px;
			height: 54px;
		}
	}
</style>
