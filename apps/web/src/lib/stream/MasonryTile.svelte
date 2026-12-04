<!--
	@component
	An item in the masonry view (SI-552): its image at its own shape, untinted. Hovering, focusing
	or selecting it raises a night panel over the image's lower part with the source, the title,
	the summary and the scores. On a touch screen the first tap raises the panel, the second opens
	the reader. An item without an image is a text tile with the panel's contents. docs/stream.md
-->
<script lang="ts">
	import type { StreamItem } from '@hotaru/sdk';
	import { Play } from '@lucide/svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { itemTime } from '#lib/dates.ts';
	import { clock } from '#lib/time.svelte.ts';
	import ScoreBars from './ScoreBars.svelte';
	import SourceIcon from './SourceIcon.svelte';
	import { cachedImageSrc } from './stream.svelte.ts';

	type Props = {
		item: StreamItem;
		/** The reader's address for the item, resolved. */
		href: string;
		selected: boolean;
		/** Raised by a tap on a touch screen: the next tap opens. */
		revealed: boolean;
		onopen: (event: MouseEvent) => void;
		onreveal: () => void;
	};

	let { item, href, selected, revealed, onopen, onreveal }: Props = $props();

	let imageFailed = $state(false);
	/** The image's own shape, once it loaded. Very tall or wide ones are cut to 1:2 or 2:1. */
	let ratio = $state<number | null>(null);
	const image = $derived(
		(item.imageUrl || item.screenshot) && !imageFailed ? cachedImageSrc(item.itemId) : null
	);
	// Until it loads: 16:9 for a screenshot (a 1280 × 720 window), 4:3 for the rest.
	const shape = $derived(ratio ?? (item.imageUrl ? 4 / 3 : 16 / 9));
	const dates = dateSettings();
	const time = $derived(itemTime(item, clock.now, dates()));
	const scored = $derived(item.signal !== null || item.facts !== null || item.hype !== null);
	const video = $derived(item.sourceType === 'youtube' || item.videoKind !== null);
	const id = $derived(`tile-${item.itemId}`);

	function loaded(event: Event) {
		const { naturalWidth: w, naturalHeight: h } = event.currentTarget as HTMLImageElement;
		if (w && h) ratio = Math.min(2, Math.max(0.5, w / h));
	}

	/**
	 * A click anywhere on the tile opens the reader. Without a mouse, the first tap shows what the
	 * item is, the second opens it. On the tile, not its links: the first tap focuses the link,
	 * which raises the panel under the finger, so the browser sends the click to the tile.
	 */
	function open(event: MouseEvent) {
		const touch = window.matchMedia('(hover: none)').matches;
		if (touch && image && !revealed) {
			event.preventDefault();
			onreveal();
			return;
		}
		onopen(event);
	}
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- href comes resolved from the stream -->
<!-- The click on the tile catches taps the browser sends past the links (see open()). Keyboards
     use the title's link, whose click comes here too. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<article
	class={['tile', { read: item.readAt, selected, revealed, 'no-image': !image }]}
	aria-labelledby={id}
	data-item-id={item.itemId}
	tabindex="-1"
	onclick={open}
>
	{#if image}
		<a class="media" {href} tabindex="-1" aria-hidden="true">
			<img
				src={image}
				alt=""
				loading="lazy"
				decoding="async"
				referrerpolicy="no-referrer"
				style:aspect-ratio={shape}
				onload={loaded}
				onerror={() => (imageFailed = true)}
			/>
			{#if video}<span class="badge"><Play aria-hidden="true" /></span>{/if}
		</a>
	{/if}
	<div class="panel">
		<p class="meta">
			<SourceIcon title={item.sourceTitle} siteUrl={item.sourceSiteUrl} itemUrl={item.url} />
			<span class="source">{item.sourceTitle}</span>
			<span aria-hidden="true">·</span>
			<time datetime={item.publishedAt} title={time.title}>{time.text}</time>
		</p>
		<h2 {id}><a {href}>{item.title}</a></h2>
		{#if item.summary || item.excerpt}
			<p class="summary">{item.summary ?? item.excerpt}</p>
		{/if}
		{#if scored}<ScoreBars {item} />{/if}
	</div>
</article>

<style>
	.tile {
		position: relative;
		overflow: hidden;
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
		/* Below the band and the stream's sticky header (Stream.svelte says where it ends). */
		scroll-margin-top: calc(
			var(--stream-sticky-bottom, calc(var(--band-height) + env(safe-area-inset-top))) +
				var(--space-4)
		);
		transition:
			border-color var(--duration-fast) var(--ease-out),
			box-shadow var(--duration) var(--ease-out);
	}

	.tile:focus {
		outline: none;
	}

	.tile:hover {
		border-color: var(--line-strong);
	}

	/* The selected item (j/k) carries the focus light. */
	.selected {
		border-color: color-mix(in srgb, var(--firefly-line) 55%, transparent);
		box-shadow: 0 0 0 3px var(--firefly-soft);
	}

	.media {
		display: block;
	}

	img {
		display: block;
		width: 100%;
		height: auto;
		object-fit: cover;
		background: var(--night-3);
	}

	.badge {
		position: absolute;
		top: var(--space-2);
		right: var(--space-2);
		display: inline-flex;
		padding: var(--space-1);
		border-radius: var(--radius-full);
		background: var(--scrim);
		color: var(--scrim-ink);
	}

	.badge :global(svg) {
		width: 0.875rem;
		height: 0.875rem;
	}

	/* Over the image's lower part, a night panel, not a tint: the rest of the image stays as it is. */
	.panel {
		display: grid;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-4) var(--space-4);
		background: var(--night-2);
		border-top: 1px solid var(--line);
	}

	.tile:not(.no-image) .panel {
		position: absolute;
		inset: auto 0 0;
		max-height: 100%;
		overflow: hidden;
		opacity: 0;
		transform: translateY(0.5rem);
		pointer-events: none;
		transition:
			opacity var(--duration-fast) var(--ease-out),
			transform var(--duration) var(--ease-out);
	}

	@media (hover: hover) {
		.tile:not(.no-image):hover .panel {
			opacity: 1;
			transform: none;
			pointer-events: auto;
		}
	}

	.tile:not(.no-image):focus-within .panel,
	.tile:not(.no-image).selected .panel,
	.tile:not(.no-image).revealed .panel {
		opacity: 1;
		transform: none;
		pointer-events: auto;
	}

	@media (prefers-reduced-motion: reduce) {
		.tile,
		.tile .panel {
			transition: none;
		}
	}

	.meta {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-xs);
	}

	.source {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	time {
		flex: none;
	}

	h2 {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--weight-semibold);
		line-height: var(--leading-tight);
	}

	h2 a {
		color: var(--ink);
		text-decoration: none;
	}

	/* The whole tile opens the reader. */
	h2 a::after {
		content: '';
		position: absolute;
		inset: 0;
	}

	.read h2 a {
		color: var(--ink-2);
	}

	.summary {
		display: -webkit-box;
		margin: 0;
		overflow: hidden;
		color: var(--ink-2);
		font-size: var(--text-sm);
		line-height: var(--leading-normal);
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
	}

	.no-image .summary {
		-webkit-line-clamp: 5;
		line-clamp: 5;
	}

	/* Above the tile-wide link, so the score tooltips show. */
	.panel :global(.scores) {
		position: relative;
	}
</style>
