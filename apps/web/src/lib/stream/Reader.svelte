<!--
	@component
	A clean reading view of one item: its source and date, title, image and full content (feed
	HTML, sanitized when it was fetched). A YouTube item shows its player instead of the image.
	When the feed only has an excerpt, it offers the full article from the item's page (SI-568)
	and points at the original.
-->
<script lang="ts">
	import type { ItemResponse, StreamItem } from '@hotaru/sdk';
	import {
		ArrowLeft,
		Bookmark,
		ChevronDown,
		ChevronUp,
		Circle,
		CircleCheck,
		ExternalLink,
		FileText,
		MessageSquareQuote,
		ScrollText,
		Split,
		Star,
		ThumbsDown,
		ThumbsUp
	} from '@lucide/svelte';
	import { sendToChat } from '#lib/agent/quote.svelte.ts';
	import {
		HotaruApiError,
		WEIGHT_STEPS,
		weightStepIndex,
		type ItemLabel,
		type VoteReason
	} from '@hotaru/sdk';
	import Button from '#lib/components/ui/Button.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { itemTime } from '#lib/dates.ts';
	import { SOURCE_TYPE_LABELS } from '#lib/sources/types.ts';
	import { clock } from '#lib/time.svelte.ts';
	import KeywordChips from './KeywordChips.svelte';
	import CheckIcons from '#lib/checks/CheckIcons.svelte';
	import ScoreBars from './ScoreBars.svelte';
	import SourceIcon from './SourceIcon.svelte';
	import ClaimCheck from './ClaimCheck.svelte';
	import StoryCoverage from './StoryCoverage.svelte';
	import { api, cachedImageSrc, raindropLabel, voteLabels } from './stream.svelte.ts';
	import VoteWhy from './VoteWhy.svelte';
	import SendButtons from '#lib/forwarding/SendButtons.svelte';
	import { transcriptParagraphs } from './transcript.ts';
	import { youtubeVideo } from './youtube.ts';
	import YoutubePlayer from './YoutubePlayer.svelte';
	import '#lib/styles/prose.css';

	type Props = {
		/** What the stream already knows; the content arrives in `item` when loaded. */
		preview: StreamItem;
		item: ItemResponse | null;
		error?: string | null;
		onclose: () => void;
		onstar: () => void;
		ontoggleread: () => void;
		/** More (1) or less (-1) of this (SI-544); the same vote again takes it back. */
		onvote: (vote: 1 | -1) => void;
		/** Just voted down: the reader asks why, until a reason or Skip. */
		askingWhy?: boolean;
		onreason: (reason: VoteReason | null) => void;
		/**
		 * Save to Raindrop (SI-531). Shift-click always asks for the collection and tags. Left out
		 * while Raindrop isn't connected: then the reader has no save button.
		 */
		onsave?: (event: MouseEvent) => void;
		/** Split the item from its story, or put it back (SI-540). */
		onsplit?: () => void;
		/** Toggles your Signal, Facts or Hype label (SI-545). */
		onlabel?: (label: ItemLabel) => void;
		onprevious?: () => void;
		onnext?: () => void;
	};

	let {
		preview,
		item,
		error,
		onclose,
		onstar,
		ontoggleread,
		onvote,
		askingWhy = false,
		onreason,
		onsave,
		onsplit,
		onlabel,
		onprevious,
		onnext
	}: Props = $props();
	// The vote lives on the stream's entry, like read and starred.
	const votes = $derived(voteLabels(preview));
	const dates = dateSettings();

	// The user's state (read, starred) lives on the stream's entry, which the buttons change; the
	// loaded item is a copy from when it was fetched.
	// Full article (SI-568): loaded on request, kept until the reader moves to another item.
	let full = $state<ItemResponse | null>(null);
	let fullLoading = $state(false);
	let fullError = $state<string | null>(null);
	$effect(() => {
		void preview.itemId;
		full = null;
		fullError = null;
		fullLoading = false;
		transcript = null;
		transcriptOpen = false;
		transcriptError = null;
		transcriptLoading = false;
	});

	// A video's transcript (SI-535): loaded the first time it's asked for, kept while the reader
	// stays on the item. Transcripts run to thousands of words, so they aren't sent with the item.
	let transcript = $state<{ paragraphs: string[]; wordCount: number | null } | null>(null);
	let transcriptOpen = $state(false);
	let transcriptLoading = $state(false);
	let transcriptError = $state<string | null>(null);

	async function toggleTranscript() {
		if (transcriptOpen) {
			transcriptOpen = false;
			return;
		}
		if (transcript) {
			transcriptOpen = true;
			return;
		}
		const id = preview.itemId;
		transcriptLoading = true;
		transcriptError = null;
		try {
			const loaded = await api.transcript(id);
			if (preview.itemId !== id) return;
			transcript = {
				paragraphs: transcriptParagraphs(loaded.transcript),
				wordCount: loaded.wordCount
			};
			transcriptOpen = true;
		} catch {
			if (preview.itemId === id)
				transcriptError = 'Couldn’t load the transcript. Check the connection and try again.';
		} finally {
			if (preview.itemId === id) transcriptLoading = false;
		}
	}

	/**
	 * The language the AI summary was written from (SI-536), when it was translated: "German".
	 * Nothing when the item was already in the summary's language, or kept its own.
	 */
	const translatedFrom = $derived.by(() => {
		const from = body?.originalLanguage;
		const to = body?.summaryLanguage;
		if (!from || !to || to === 'original' || from === to) return null;
		try {
			return new Intl.DisplayNames(['en'], { type: 'language' }).of(from) ?? from;
		} catch {
			return from;
		}
	});

	/** The item with its content: the full article once loaded, else what the feed gave. */
	const body = $derived(full?.itemId === preview.itemId ? full : item);

	const shown = $derived(
		body ? { ...body, readAt: preview.readAt, starredAt: preview.starredAt } : preview
	);

	/** The source's weight step (SI-538), shown beside where the item comes from. */
	const weight = $derived(weightStepIndex(shown.sourceWeight));
	const NEUTRAL_STEP = 2;

	/** The content usually starts with its own image; show the feed image only when it doesn't. */
	const heroImage = $derived(
		shown.imageUrl && !(body?.content && /<img\s/i.test(body.content))
			? cachedImageSrc(shown.itemId)
			: null
	);
	/** A YouTube item plays in the reader, in place of its thumbnail. */
	const video = $derived(youtubeVideo(shown));
	/** The image that couldn't be had, so the reader goes without instead of a broken icon. */
	let failedHero = $state<string | null>(null);

	/** Less text than this is a teaser: the reader offers the full article right below it. */
	const TEASER_CHARS = 1500;
	const textLength = (html: string) => html.replace(/<[^>]*>/g, '').trim().length;
	const extracted = $derived(Boolean(body?.contentExtractedAt && body.content));
	// A video's page is a player, not an article.
	const canLoadFull = $derived(Boolean(body?.url) && !extracted && !video);
	const teaser = $derived(
		Boolean(body) && canLoadFull && (!body!.content || textLength(body!.content) < TEASER_CHARS)
	);
	/** Why loading failed: just now, or on an earlier try (an "always" source's automatic one). */
	// A video's stored error is about its transcript (SI-535), not an article.
	const failure = $derived(
		fullError ?? (extracted || video ? null : (body?.extractionError ?? null))
	);

	/**
	 * Replaces the teaser with the full article from the item's page. Returns false when there's
	 * nothing to load, so the "f" shortcut can leave the key alone.
	 */
	export function loadFullArticle(): boolean {
		if (!canLoadFull || fullLoading) return false;
		const id = preview.itemId;
		fullLoading = true;
		fullError = null;
		api
			.loadFullArticle(id)
			.then((loaded) => {
				if (preview.itemId === id) full = loaded;
			})
			.catch((caught: unknown) => {
				if (preview.itemId !== id) return;
				fullError =
					caught instanceof HotaruApiError && caught.status === 422 && caught.detail
						? caught.detail
						: 'Something went wrong. Check the connection and try again.';
			})
			.finally(() => {
				if (preview.itemId === id) fullLoading = false;
			});
		return true;
	}

	/**
	 * Players embedded in the content load from youtube-nocookie.com, the only YouTube host the
	 * Content-Security-Policy allows (hooks.server.ts). New content is rewritten when it's
	 * cleaned; this covers items stored before.
	 */
	const html = $derived(
		body?.content?.replace(
			/(<iframe[^>]*\ssrc=")https:\/\/(?:www\.)?youtube\.com\/embed\//g,
			'$1https://www.youtube-nocookie.com/embed/'
		)
	);

	const host = (url: string) => {
		try {
			return new URL(url).hostname.replace(/^www\./, '');
		} catch {
			return url;
		}
	};

	/** Links in feed content open in a new tab and send no referrer. */
	function externalLinks(node: HTMLElement) {
		$effect(() => {
			void body?.content;
			for (const link of node.querySelectorAll('a[href]')) {
				link.setAttribute('target', '_blank');
				link.setAttribute('rel', 'noopener noreferrer');
			}
			for (const image of node.querySelectorAll('img')) {
				image.setAttribute('loading', 'lazy');
				image.setAttribute('referrerpolicy', 'no-referrer');
			}
			// Embedded players: full screen allowed, and the origin sent, which YouTube needs.
			for (const frame of node.querySelectorAll('iframe')) {
				frame.setAttribute('loading', 'lazy');
				frame.setAttribute('allow', 'encrypted-media; fullscreen; picture-in-picture');
				frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
				if (!frame.title) frame.title = 'Embedded video';
			}
		});
	}
</script>

<article class="reader" aria-labelledby="reader-title">
	<div class="toolbar">
		<Button variant="ghost" onclick={onclose} aria-keyshortcuts="Escape">
			{#snippet icon()}<ArrowLeft />{/snippet}
			Stream
		</Button>
		<div class="tools">
			{#if onprevious}
				<Button variant="ghost" size="sm" onclick={onprevious} aria-label="Previous item (k)">
					{#snippet icon()}<ChevronUp />{/snippet}
				</Button>
			{/if}
			{#if onnext}
				<Button variant="ghost" size="sm" onclick={onnext} aria-label="Next item (j)">
					{#snippet icon()}<ChevronDown />{/snippet}
				</Button>
			{/if}
			<Button
				variant="ghost"
				size="sm"
				onclick={() => onvote(1)}
				aria-pressed={preview.vote === 1}
				aria-label="{votes.up} (+)"
				class={preview.vote === 1 ? 'voted-up' : ''}
			>
				{#snippet icon()}<ThumbsUp />{/snippet}
			</Button>
			<Button
				variant="ghost"
				size="sm"
				onclick={() => onvote(-1)}
				aria-pressed={preview.vote === -1}
				aria-label="{votes.down} (-)"
				class={preview.vote === -1 ? 'voted-down' : ''}
			>
				{#snippet icon()}<ThumbsDown />{/snippet}
			</Button>
			<Button
				variant="ghost"
				size="sm"
				onclick={onstar}
				aria-pressed={Boolean(shown.starredAt)}
				aria-label="Star (s)"
				class={shown.starredAt ? 'starred' : ''}
			>
				{#snippet icon()}<Star />{/snippet}
			</Button>
			<Button
				variant="ghost"
				size="sm"
				onclick={() => sendToChat(preview)}
				aria-label="Send to chat (c)"
			>
				{#snippet icon()}<MessageSquareQuote />{/snippet}
			</Button>
			{#if onsave && shown.url}
				<Button
					variant="ghost"
					size="sm"
					onclick={onsave}
					aria-label="{raindropLabel(preview.raindropStatus)} (b)"
					class={['raindrop', preview.raindropStatus ?? '']}
				>
					{#snippet icon()}<Bookmark />{/snippet}
				</Button>
			{/if}
			<SendButtons item={preview} />
			<Button
				variant="ghost"
				size="sm"
				onclick={ontoggleread}
				aria-label={shown.readAt ? 'Mark as unread (m)' : 'Mark as read (m)'}
			>
				{#snippet icon()}{#if shown.readAt}<CircleCheck />{:else}<Circle />{/if}{/snippet}
			</Button>
			{#if canLoadFull && !teaser}
				<Button
					variant="ghost"
					size="sm"
					loading={fullLoading}
					onclick={() => loadFullArticle()}
					aria-label="Load the full article (f)"
				>
					{#snippet icon()}<FileText />{/snippet}
				</Button>
			{/if}
			{#if shown.url}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an external link -->
				<Button href={shown.url} target="_blank" rel="noopener noreferrer" size="sm">
					{#snippet icon()}<ExternalLink />{/snippet}
					Original
				</Button>
			{/if}
		</div>
	</div>

	<header>
		<p class="meta">
			<SourceIcon title={shown.sourceTitle} siteUrl={shown.sourceSiteUrl} itemUrl={shown.url} />
			<span class="source">{shown.sourceTitle}</span>
			<span aria-hidden="true">·</span>
			<time datetime={shown.publishedAt} title={itemTime(shown, clock.now, dates()).title}
				>{itemTime(shown, clock.now, dates()).text}</time
			>
			{#if shown.author}<span aria-hidden="true">·</span> <span>{shown.author}</span>{/if}
		</p>
		<p class="origin">
			{SOURCE_TYPE_LABELS[
				shown.sourceType
			]}{#if weight !== NEUTRAL_STEP}{` · Weight: ${WEIGHT_STEPS[weight]!.label}`}{/if}
		</p>
		<h1 id="reader-title">{shown.title}</h1>
		<KeywordChips keywords={shown.keywords} />
		<CheckIcons answers={shown.checks} />
		{#if onlabel}
			<div class="labels">
				<span class="labels-name">Your label</span>
				<ScoreBars item={preview} {onlabel} />
			</div>
		{/if}
		{#if preview.alsoCoveredBy.length || preview.storySplit}
			<div class="story">
				<StoryCoverage
					members={preview.alsoCoveredBy}
					open
					storyId={preview.storyId}
					newCount={preview.storyNew}
				/>
				{#if preview.storySplit}
					<p class="split-note">You split this item from its story.</p>
				{/if}
				{#if onsplit}
					<Button variant="ghost" size="sm" onclick={onsplit}>
						{#snippet icon()}<Split />{/snippet}
						{preview.storySplit ? 'Put back into its story' : 'Split from story'}
					</Button>
				{/if}
			</div>
		{/if}
		{#if askingWhy}
			<VoteWhy onreason={(reason) => onreason(reason)} onskip={() => onreason(null)} />
		{/if}
	</header>

	{#if video}
		{#key video.id}
			<YoutubePlayer
				{video}
				title={shown.title}
				poster={shown.imageUrl ? cachedImageSrc(shown.itemId) : null}
			/>
		{/key}
	{:else if heroImage && heroImage !== failedHero}
		<img class="hero" src={heroImage} alt="" onerror={() => (failedHero = heroImage)} />
	{/if}

	{#if shown.summary}
		<section class="summary" aria-labelledby="reader-summary">
			<h2 id="reader-summary">
				Summary{#if translatedFrom}<span class="from">{` · from ${translatedFrom}`}</span>{/if}
			</h2>
			<p>{shown.summary}</p>
			{#if body?.keyPoints.length}
				<ul>
					{#each body.keyPoints as point, i (i)}<li>{point}</li>{/each}
				</ul>
			{/if}
		</section>
	{/if}

	{#if body}
		<ClaimCheck itemId={preview.itemId} check={body.claimCheck} storySize={preview.storySize} />
	{/if}

	{#if error}
		<p role="alert">{error}</p>
	{:else if !body}
		<div class="loading" aria-busy="true" aria-label="Loading the content">
			<span></span><span></span><span></span>
		</div>
	{:else}
		{#if body.content}
			<div class="prose" use:externalLinks>
				<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized with sanitize-html when fetched or extracted (packages/core/src/feeds/normalize.ts) -->
				{@html html}
			</div>
		{:else if body.excerpt}
			<p class="prose">{body.excerpt}</p>
		{/if}

		{#if extracted && body.url}
			<p class="source-note">
				Full article from
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an external link -->
				<a href={body.url} target="_blank" rel="noopener noreferrer">{host(body.url)}</a>.
			</p>
		{:else if teaser || failure || (!body.content && body.contentPrunedAt)}
			<div class="note" aria-live="polite">
				<p>
					{#if failure}
						Couldn’t load the full article: {failure}
					{:else if body.contentPrunedAt && !body.content}
						The full text was removed after 90 days to save space.
					{:else}
						The feed only has {body.content || body.excerpt ? 'this excerpt' : 'the title'}.
					{/if}
					{#if body.url}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an external link -->
						<a href={body.url} target="_blank" rel="noopener noreferrer"
							>Read it on the original site</a
						>.
					{/if}
				</p>
				{#if canLoadFull}
					<Button
						size="sm"
						loading={fullLoading}
						onclick={() => loadFullArticle()}
						aria-keyshortcuts="f"
					>
						{#snippet icon()}<FileText />{/snippet}
						{failure ? 'Try again' : 'Load full article'}
					</Button>
				{/if}
			</div>
		{/if}

		{#if video && body.hasTranscript}
			<div class="transcript-toggle">
				<Button
					size="sm"
					loading={transcriptLoading}
					aria-expanded={transcriptOpen}
					aria-controls="reader-transcript"
					onclick={toggleTranscript}
				>
					{#snippet icon()}<ScrollText />{/snippet}
					{transcriptOpen ? 'Hide transcript' : 'Show transcript'}
				</Button>
				{#if transcriptError}<p role="alert">{transcriptError}</p>{/if}
			</div>
			{#if transcriptOpen && transcript}
				<section
					id="reader-transcript"
					class="transcript"
					aria-labelledby="reader-transcript-title"
				>
					<h2 id="reader-transcript-title">
						Transcript{#if transcript.wordCount}<span class="from"
								>{` · ${transcript.wordCount.toLocaleString()} words`}</span
							>{/if}
					</h2>
					<div class="prose">
						{#each transcript.paragraphs as paragraph, i (i)}<p>{paragraph}</p>{/each}
					</div>
				</section>
			{/if}
		{/if}
	{/if}
</article>

<style>
	.reader {
		display: grid;
		/* minmax(0, …): a wide child (the toolbar, a long word, a wide image) can't widen the page. */
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-5);
		max-width: 44rem;
		margin-inline: auto;
		padding-bottom: var(--space-8);
	}

	.toolbar {
		position: sticky;
		top: var(--reader-sticky-top, calc(var(--band-height) + env(safe-area-inset-top)));
		z-index: 2;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		margin-inline: calc(var(--space-3) * -1);
		padding: var(--space-2) var(--space-3);
		background: var(--glass-reader);
		backdrop-filter: blur(12px);
		border-bottom: 1px solid var(--line);
	}

	.toolbar > :global(:first-child) {
		flex-shrink: 0;
	}

	/* On a phone the buttons don't all fit: the row scrolls sideways instead of widening the page. */
	.tools {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.tools::-webkit-scrollbar {
		display: none;
	}

	.tools > :global(*) {
		flex-shrink: 0;
	}

	.tools :global(.voted-up) {
		color: var(--firefly-line);
	}

	.tools :global(.voted-down) {
		color: var(--ember);
	}

	.tools :global(:is(.voted-up, .voted-down) svg) {
		fill: currentColor;
	}

	.tools :global(.starred) {
		color: var(--lantern);
	}

	.tools :global(.starred svg) {
		fill: currentColor;
	}

	.tools :global(.raindrop.saved) {
		color: var(--firefly-line);
	}

	.tools :global(.raindrop.saved svg) {
		fill: currentColor;
	}

	.tools :global(.raindrop.failed) {
		color: var(--ember);
	}

	.tools :global(.raindrop.saving svg) {
		opacity: 0.5;
	}

	/* Sent to Readwise Reader or MyMind (SI-562): the same light as a Raindrop save. */
	.tools :global(.send.saved) {
		color: var(--firefly-line);
	}

	.tools :global(.send.failed) {
		color: var(--ember);
	}

	.tools :global(.send.saving svg) {
		opacity: 0.5;
	}

	.labels {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-3);
		margin-top: var(--space-2);
	}

	.labels-name {
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.story {
		display: grid;
		justify-items: start;
		gap: var(--space-1);
		margin-top: var(--space-2);
	}

	.split-note {
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	header {
		display: grid;
		gap: var(--space-3);
	}

	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.source {
		font-weight: var(--weight-medium);
		color: var(--ink);
	}

	h1 {
		font-size: var(--text-2xl);
		line-height: 1.15;
		letter-spacing: -0.022em;
	}

	.hero {
		width: 100%;
		max-height: 60vh;
		object-fit: cover;
		border-radius: var(--radius-l);
		background: var(--night-3);
	}

	.note {
		display: grid;
		justify-items: start;
		gap: var(--space-3);
		color: var(--ink-2);
		padding: var(--space-4);
		border: 1px dashed var(--line-strong);
		border-radius: var(--radius-m);
	}

	/* A video's transcript, on request, after the description. */
	.transcript-toggle {
		display: grid;
		justify-items: start;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}

	.transcript {
		display: grid;
		gap: var(--space-3);
		max-width: var(--measure);
		padding-top: var(--space-4);
		border-top: 1px solid var(--line);
	}

	.transcript h2 {
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--ink-3);
	}

	.transcript .from {
		font-weight: normal;
	}

	/* The AI summary: a quiet panel before the article, so it reads as a preface, not as text. */
	.summary {
		display: grid;
		gap: var(--space-2);
		max-width: var(--measure);
		padding: var(--space-4);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		color: var(--ink-2);
	}

	.summary h2 {
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		color: var(--ink-3);
	}

	.summary .from {
		font-weight: normal;
	}

	.summary ul {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding-left: 1.2em;
	}

	.origin {
		margin-top: calc(-1 * var(--space-2));
		font-size: var(--text-xs);
		color: var(--ink-3);
	}

	.source-note {
		font-size: var(--text-sm);
		color: var(--ink-3);
	}

	.loading {
		display: grid;
		gap: var(--space-3);
	}

	.loading span {
		height: 0.9rem;
		border-radius: var(--radius-s);
		background: var(--night-3);
		animation: shimmer 1.4s ease-in-out infinite;
	}

	.loading span:nth-child(2) {
		width: 92%;
	}

	.loading span:nth-child(3) {
		width: 64%;
	}

	@keyframes shimmer {
		50% {
			opacity: 0.45;
		}
	}

	/* The content's own styles are in #lib/styles/prose.css. */
</style>
