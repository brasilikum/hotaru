<!--
	@component
	What a web page's recipe finds now (SI-556): the first posts, or the text that is watched.
-->
<script lang="ts">
	import type { SourcePreviewResponse } from '@hotaru/sdk';
	import { dateSettings } from '#lib/date-settings.ts';
	import { relativeTime } from '#lib/dates.ts';
	import { clock } from '#lib/time.svelte.ts';

	type Props = { preview: SourcePreviewResponse; watched: boolean };
	let { preview, watched }: Props = $props();
	const dates = dateSettings();
</script>

<section class="preview" aria-label="Preview">
	{#if watched}
		<h3>The text Hotaru watches{preview.subscriptionId ? ' · you follow this already' : ''}</h3>
		<p class="text">{preview.text ?? ''}</p>
	{:else}
		<h3>
			{preview.itemCount === 1 ? '1 post' : `${preview.itemCount} posts`}{preview.subscriptionId
				? ' · you follow this already'
				: ''}
		</h3>
		<ul>
			{#each preview.items as item, i (i)}
				<li>
					<span class="item-title">{item.title}</span>
					<span class="item-meta">
						{relativeTime(item.publishedAt, clock.now, dates())}{item.url
							? ` · ${item.url}`
							: ' · no link'}
					</span>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	.preview {
		padding-top: var(--space-3);
		border-top: 1px solid var(--line);
	}

	h3 {
		margin: 0 0 var(--space-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--ink-2);
	}

	ul {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: grid;
		gap: 2px;
		min-width: 0;
	}

	.item-title {
		color: var(--ink);
	}

	.item-meta,
	.text {
		color: var(--ink-3);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.text {
		margin: 0;
		max-height: 12rem;
		overflow: auto;
		white-space: pre-line;
	}
</style>
