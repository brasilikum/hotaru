<!--
	@component
	One item in the stream: a big image when there is one, the source with its favicon, how long
	ago it was published, the title, its AI summary (SI-536) or else the feed's excerpt, a video badge, its first three keywords (SI-537), the item's Signal, Facts and Hype
	(SI-541), the other sources of its story (SI-540), and its actions, with the vote (SI-544). An item the AI gate filtered out says why; in the For you order, an
	item says why it ranks where it does (SI-542).
	Read items fall back into the dark; the selected one (j/k) carries the focus light.
-->
<script lang="ts">
	import type { ItemLabel, StreamItem, VoteReason } from '@hotaru/sdk';
	import {
		Bookmark,
		Circle,
		CircleCheck,
		ExternalLink,
		EyeOff,
		ShieldCheck,
		ShieldX,
		MessageSquareQuote,
		Play,
		Star,
		ThumbsDown,
		ThumbsUp
	} from '@lucide/svelte';
	import { sendToChat } from '#lib/agent/quote.svelte.ts';
	import { dateSettings } from '#lib/date-settings.ts';
	import { duration, itemTime, readingTime } from '#lib/dates.ts';
	import { clock } from '#lib/time.svelte.ts';
	import KeywordChips from './KeywordChips.svelte';
	import RankWhy from './RankWhy.svelte';
	import CheckIcons from '#lib/checks/CheckIcons.svelte';
	import { shows } from '#lib/checks/answers.ts';
	import ScoreBars from './ScoreBars.svelte';
	import SourceIcon from './SourceIcon.svelte';
	import StoryCoverage from './StoryCoverage.svelte';
	import { cachedImageSrc, raindropLabel, voteLabels } from './stream.svelte.ts';
	import VoteWhy from './VoteWhy.svelte';

	type Props = {
		item: StreamItem;
		/** The reader view of this item. */
		href: string;
		selected?: boolean;
		onopen: (event: MouseEvent) => void;
		onoriginal: () => void;
		onstar: () => void;
		ontoggleread: () => void;
		/** More (1) or less (-1) of this (SI-544); the same vote again takes it back. */
		onvote: (vote: 1 | -1) => void;
		/** Just voted down: the card asks why, until a reason or Skip. */
		askingWhy?: boolean;
		onreason: (reason: VoteReason | null) => void;
		/** Toggles your Signal, Facts or Hype label (SI-545). */
		onlabel: (label: ItemLabel) => void;
		/**
		 * Save to Raindrop (SI-531). Shift-click always asks for the collection and tags. Left out
		 * while Raindrop isn't connected: then the card has no save button.
		 */
		onsave?: (event: MouseEvent) => void;
		/** Why the gate filtered the item out (SI-539). Null: it didn't. */
		gateNote?: string | null;
	};

	let {
		item,
		href,
		selected = false,
		onopen,
		onoriginal,
		onstar,
		ontoggleread,
		onvote,
		askingWhy = false,
		onreason,
		onlabel,
		onsave,
		gateNote = null
	}: Props = $props();

	const saveLabel = $derived(raindropLabel(item.raindropStatus));
	const votes = $derived(voteLabels(item));

	const video = $derived.by(() => {
		const media = item.media?.find(
			(m) => m.type?.startsWith('video') || m.durationSeconds !== undefined
		);
		if (item.sourceType !== 'youtube' && !media?.type?.startsWith('video')) return null;
		return { duration: media?.durationSeconds };
	});

	let imageFailed = $state(false);
	// From the local image cache (SI-527), never from the original site.
	// Its own image, or else a screenshot of its page (SI-543).
	const image = $derived(
		(item.imageUrl || item.screenshot) && !imageFailed ? cachedImageSrc(item.itemId) : null
	);
	const id = $derived(`item-${item.itemId}`);
	const dates = dateSettings();
	const time = $derived(itemTime(item, clock.now, dates()));
	// Videos show their duration instead.
	const reading = $derived(video ? null : readingTime(item.wordCount));
	// Scored, or labeled by you (SI-545): the scores double as your label toggles.
	const scored = $derived(
		item.signal !== null || item.facts !== null || item.hype !== null || item.labels.length > 0
	);
	// Answers to the user's own checks that apply to the item (SI-567).
	const checked = $derived((item.checks ?? []).some(shows));
	// Other sources of the same story (SI-540): the stream shows them as this card.
	const story = $derived(item.alsoCoveredBy.length > 0);
</script>

<!-- What kind of video it is (SI-526), and how long, when known. -->
{#snippet videoBadge(seconds: number | undefined)}
	<Play aria-hidden="true" />
	{#if item.videoKind === 'short'}
		Short{seconds ? ` · ${duration(seconds)}` : ''}
	{:else if item.videoKind === 'live'}
		Live
	{:else}
		{seconds ? duration(seconds) : 'Video'}
	{/if}
{/snippet}

<!-- eslint-disable svelte/no-navigation-without-resolve -- the reader href comes resolved from the parent; the other link is the external original -->
<article
	class={[
		'card',
		{
			read: item.readAt,
			selected,
			'no-image': !image,
			'has-foot': gateNote || scored || item.keywords.length || item.rank || askingWhy || story
		}
	]}
	aria-labelledby={id}
	data-item-id={item.itemId}
	tabindex="-1"
>
	{#if image}
		<a class="media" {href} onclick={onopen} tabindex="-1" aria-hidden="true">
			<img
				src={image}
				alt=""
				loading="lazy"
				decoding="async"
				referrerpolicy="no-referrer"
				onerror={() => (imageFailed = true)}
			/>
			{#if video}
				<span class="badge">{@render videoBadge(video.duration)}</span>
			{/if}
		</a>
	{/if}

	<div class="body">
		<p class="meta">
			<SourceIcon title={item.sourceTitle} siteUrl={item.sourceSiteUrl} itemUrl={item.url} />
			<span class="source">{item.sourceTitle}</span>
			<span aria-hidden="true">·</span>
			<time datetime={item.publishedAt} title={time.title}>{time.text}</time>
			{#if video && !image}
				<span class="badge inline">{@render videoBadge(video.duration)}</span>
			{/if}
			{#if reading}
				<span aria-hidden="true">·</span>
				<span class="reading">{reading}</span>
			{/if}
		</p>

		<h2 {id}><a {href} onclick={onopen}>{item.title}</a></h2>

		{#if item.summary}
			<p class="excerpt summary">{item.summary}</p>
		{:else if item.excerpt}
			<p class="excerpt">{item.excerpt}</p>
		{/if}

		{#if gateNote || scored || checked || item.keywords.length || item.rank || askingWhy || story || item.research}
			<div class="foot">
				{#if askingWhy}
					<VoteWhy onreason={(reason) => onreason(reason)} onskip={() => onreason(null)} />
				{/if}
				<KeywordChips keywords={item.keywords} limit={3} />
				{#if scored}<ScoreBars {item} {onlabel} />{/if}
				{#if checked}<CheckIcons answers={item.checks} />{/if}
				{#if item.rank}<RankWhy {item} rank={item.rank} />{/if}
				{#if story}<StoryCoverage
						members={item.alsoCoveredBy}
						storyId={item.storyId}
						newCount={item.storyNew}
					/>{/if}
				{#if gateNote}
					<p class="gate"><EyeOff aria-hidden="true" />{gateNote}</p>
				{/if}
				{#if item.research}
					{@const r = item.research}
					<!-- The claim check (SI-551); the reader has the claims. -->
					<p class={['research', { disputed: r.disputed }]} title="Claim check against its story">
						{#if r.disputed}<ShieldX aria-hidden="true" />{:else}<ShieldCheck
								aria-hidden="true"
							/>{/if}
						Claims: {[
							r.supported && `${r.supported} supported`,
							r.disputed && `${r.disputed} disputed`,
							r.unverified && `${r.unverified} unverified`
						]
							.filter(Boolean)
							.join(' · ')}
					</p>
				{/if}
			</div>
		{/if}

		<div class="actions">
			{#if item.url}
				<a
					class="action"
					href={item.url}
					target="_blank"
					rel="noopener noreferrer"
					onclick={onoriginal}
					aria-label="Open the original"
					title="Open the original (v)"
				>
					<ExternalLink aria-hidden="true" />
				</a>
			{/if}
			{#if item.url && onsave}
				<button
					class={['action', 'save', item.raindropStatus]}
					aria-label={saveLabel}
					title="{saveLabel} (b)"
					onclick={onsave}
				>
					<Bookmark aria-hidden="true" />
				</button>
			{/if}
			<button
				class={['action', 'up', { on: item.vote === 1 }]}
				aria-pressed={item.vote === 1}
				aria-label={votes.up}
				title="{votes.up} (+)"
				onclick={() => onvote(1)}
			>
				<ThumbsUp aria-hidden="true" />
			</button>
			<button
				class={['action', 'down', { on: item.vote === -1 }]}
				aria-pressed={item.vote === -1}
				aria-label={votes.down}
				title="{votes.down} (-)"
				onclick={() => onvote(-1)}
			>
				<ThumbsDown aria-hidden="true" />
			</button>
			<button
				class={['action', { on: item.starredAt }]}
				aria-pressed={Boolean(item.starredAt)}
				aria-label="Star"
				title="Star (s)"
				onclick={onstar}
			>
				<Star aria-hidden="true" />
			</button>
			<button
				class="action"
				aria-label="Send to chat"
				title="Send to chat (c)"
				onclick={() => sendToChat(item)}
			>
				<MessageSquareQuote aria-hidden="true" />
			</button>
			<button
				class="action"
				aria-label={item.readAt ? 'Mark as unread' : 'Mark as read'}
				title={item.readAt ? 'Mark as unread (m)' : 'Mark as read (m)'}
				onclick={ontoggleread}
			>
				{#if item.readAt}<CircleCheck aria-hidden="true" />{:else}<Circle aria-hidden="true" />{/if}
			</button>
		</div>
	</div>
</article>

<style>
	/* A column: the image, then the body, which fills the rest when a grid row is taller. The
	   card's own width decides its layout, so a narrow grid column gets the stacked one. */
	.card {
		display: flex;
		flex-direction: column;
		height: 100%;
		container-type: inline-size;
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

	.card:focus {
		outline: none;
	}

	/* The selected item (j/k) carries the focus light. */
	.selected {
		border-color: color-mix(in srgb, var(--firefly-line) 55%, transparent);
		box-shadow: 0 0 0 3px var(--firefly-soft);
	}

	.media {
		position: relative;
		display: block;
		aspect-ratio: 16 / 9;
		background: var(--night-3);
		overflow: hidden;
	}

	.media img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.badge {
		position: absolute;
		right: var(--space-3);
		bottom: var(--space-3);
		display: inline-flex;
		align-items: center;
		gap: 0.3em;
		height: 1.6rem;
		padding: 0 0.55rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		font-variant-numeric: tabular-nums;
		color: var(--scrim-ink);
		background: var(--scrim);
		border-radius: var(--radius-s);
	}

	.badge :global(svg) {
		width: 0.95em;
		height: 0.95em;
		fill: currentColor;
	}

	.badge.inline {
		position: static;
		margin-left: var(--space-1);
		color: var(--ink);
		background: var(--night-3);
	}

	.card {
		min-width: 0;
	}

	/* The actions sit at the end of the source line, but come last when read aloud. */
	.body {
		flex: 1;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-content: start;
		grid-template-areas:
			'meta actions'
			'title title'
			'excerpt excerpt';
		align-items: center;
		column-gap: var(--space-2);
		row-gap: var(--space-2);
		padding: var(--space-2) var(--space-3) var(--space-5) var(--space-5);
	}

	h2,
	.excerpt {
		padding-right: var(--space-2);
	}

	.meta {
		grid-area: meta;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.source {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: var(--weight-medium);
		color: var(--ink);
	}

	time {
		flex: none;
		font-variant-numeric: tabular-nums;
	}

	h2 {
		grid-area: title;
		font-size: var(--text-lg);
		line-height: 1.25;
		letter-spacing: -0.015em;
	}

	/* Only the line toggles: the colour stays grey from the start. The `text-decoration`
	   shorthand would reset the colour to currentColor (the ink, white at night), and the
	   link transition from base.css then animates that to grey, a white flash (SI-582). */
	h2 a {
		color: var(--ink);
		text-decoration-line: none;
		text-decoration-color: var(--line-strong);
	}

	/* The card, not just the link, so it holds over the image, the chips and the actions too. */
	.card:hover h2 a {
		text-decoration-line: underline;
	}

	/* The whole card is the reader link's target area for touch. */
	h2 a::after {
		content: '';
		position: absolute;
		inset: 0;
	}

	.card {
		position: relative;
	}

	.excerpt {
		grid-area: excerpt;
		color: var(--ink-2);
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
		max-width: var(--measure);
	}

	/* A summary is up to three sentences: one line more than an excerpt, so it rarely cuts off. */
	.summary {
		-webkit-line-clamp: 4;
		line-clamp: 4;
	}

	/* The scores, and on a filtered card why, under the excerpt. Only then does the grid get the
	   row. */
	.has-foot .body {
		grid-template-areas:
			'meta actions'
			'title title'
			'excerpt excerpt'
			'foot foot';
	}

	.foot {
		grid-area: foot;
		display: grid;
		gap: var(--space-2);
		margin-top: var(--space-1);
	}

	.gate {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.research {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-xs);
	}

	.research.disputed {
		color: var(--ember);
	}

	.research :global(svg) {
		flex: none;
		width: 1em;
		height: 1em;
	}

	.gate :global(svg) {
		flex: none;
		width: 1em;
		height: 1em;
	}

	.actions {
		grid-area: actions;
		position: relative;
		z-index: 1;
		display: flex;
		gap: 2px;
	}

	.action {
		display: inline-grid;
		place-items: center;
		width: var(--hit);
		height: var(--hit);
		padding: 0;
		color: var(--ink-3);
		background: transparent;
		border: 0;
		border-radius: var(--radius-m);
		cursor: pointer;
		transition:
			color var(--duration-fast) var(--ease-out),
			background-color var(--duration-fast) var(--ease-out);
	}

	.action:hover {
		color: var(--ink);
		background: var(--night-3);
	}

	.action :global(svg) {
		width: 19px;
		height: 19px;
	}

	.action.on {
		color: var(--lantern);
	}

	.action.on :global(svg) {
		fill: currentColor;
	}

	/* More of this glows like a firefly; less of this cools to ember. */
	.up.on {
		color: var(--firefly-line);
	}

	.down.on {
		color: var(--ember);
	}

	/* Saved to Raindrop: the firefly's light, unlike the star's lantern. */
	.save.saved {
		color: var(--firefly-line);
	}

	.save.saved :global(svg) {
		fill: currentColor;
	}

	.save.failed {
		color: var(--ember);
	}

	.save.saving :global(svg) {
		animation: saving 1s ease-in-out infinite alternate;
	}

	@keyframes saving {
		to {
			opacity: 0.35;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.save.saving :global(svg) {
			animation: none;
			opacity: 0.6;
		}
	}

	/* Read items fall back into the dark. */
	.read h2 a {
		color: var(--ink-2);
		font-weight: var(--weight-medium);
	}

	.reading {
		white-space: nowrap;
	}

	.read .source {
		color: var(--ink-2);
	}

	@media (max-width: 719px) {
		.card {
			border-radius: var(--radius-m);
		}

		h2 {
			font-size: var(--text-md);
		}
	}

	/* On a phone or in a grid column, the source line needs the full width; the actions get
	   their own row, at the bottom of the card so they line up across a grid row. */
	@container (max-width: 34rem) {
		.body {
			grid-template-rows: auto auto 1fr auto;
			grid-template-areas:
				'meta meta'
				'title title'
				'excerpt excerpt'
				'actions actions';
			align-content: stretch;
			padding: var(--space-4) var(--space-4) var(--space-1);
		}

		.excerpt {
			align-self: start;
		}

		.has-foot .body {
			grid-template-rows: auto auto 1fr auto auto;
			grid-template-areas:
				'meta meta'
				'title title'
				'excerpt excerpt'
				'foot foot'
				'actions actions';
		}

		/* On the left, under the scores and keywords: one edge to scan down. The row moves left by
		   the room around the first icon in its tap target, so the icon lines up with the score
		   icons above (inset by --space-1). */
		.actions {
			justify-content: flex-start;
			margin-top: calc(-1 * var(--space-1));
			margin-left: calc(var(--space-1) - (var(--hit) - 19px) / 2);
		}
	}
</style>
