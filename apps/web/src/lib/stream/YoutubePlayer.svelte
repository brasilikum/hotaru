<!--
	@component
	A YouTube video in the reader. It shows the thumbnail (from Hotaru's image cache) with a play
	button, and loads YouTube's player only on a click, so opening the reader sends nothing to
	YouTube. Shorts play in a portrait frame.
-->
<script lang="ts">
	import { Play } from '@lucide/svelte';
	import { embedUrl, type YoutubeVideo } from './youtube.ts';

	type Props = {
		video: YoutubeVideo;
		/** The video's title, for the player's accessible name. */
		title: string;
		/** The thumbnail. Without one, the play button sits on night. */
		poster: string | null;
	};

	let { video, title, poster }: Props = $props();

	let playing = $state(false);
	let failedPoster = $state(false);
	let frame = $state<HTMLIFrameElement>();

	// The player takes the focus, so Space, k, f and the arrows go to YouTube, not to Hotaru.
	$effect(() => {
		if (playing) frame?.focus();
	});

	const label = $derived(video.kind === 'live' ? 'Play the live stream' : 'Play the video');
</script>

<div class={['player', { short: video.kind === 'short' }]}>
	{#if playing}
		<!-- strict-origin-when-cross-origin: the player needs the origin; without it, YouTube
		     refuses to play ("Video player configuration error"). -->
		<iframe
			bind:this={frame}
			src={embedUrl(video.id)}
			title="YouTube video: {title}"
			allow="autoplay; encrypted-media; fullscreen; picture-in-picture; web-share"
			allowfullscreen
			referrerpolicy="strict-origin-when-cross-origin"
			loading="lazy"
		></iframe>
	{:else}
		<button type="button" class="facade" onclick={() => (playing = true)}>
			{#if poster && !failedPoster}
				<img src={poster} alt="" onerror={() => (failedPoster = true)} />
			{/if}
			<span class="play" aria-hidden="true"><Play /></span>
			<span class="visually-hidden">{label}: {title}</span>
		</button>
	{/if}
</div>

<style>
	.player {
		position: relative;
		width: 100%;
		aspect-ratio: 16 / 9;
		border-radius: var(--radius-l);
		overflow: hidden;
		background: var(--night-3);
	}

	/* Shorts are portrait: as tall as the screen allows, centered. */
	.player.short {
		aspect-ratio: 9 / 16;
		width: min(100%, 24rem, calc(75vh * 9 / 16));
		margin-inline: auto;
	}

	iframe,
	.facade {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		border: 0;
	}

	.facade {
		display: grid;
		place-items: center;
		padding: 0;
		background: transparent;
		color: var(--scrim-ink);
		cursor: pointer;
	}

	.facade:focus-visible {
		outline-offset: -4px;
	}

	img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.play {
		position: relative;
		display: grid;
		place-items: center;
		width: 4.5rem;
		height: 4.5rem;
		border-radius: var(--radius-full);
		background: var(--scrim);
		backdrop-filter: blur(6px);
		transition:
			background-color var(--duration-fast) var(--ease-out),
			transform var(--duration-fast) var(--ease-out);
	}

	.play :global(svg) {
		width: 1.75rem;
		height: 1.75rem;
		margin-left: 0.2rem;
		fill: currentColor;
	}

	.facade:hover .play {
		background: color-mix(in srgb, var(--scrim) 100%, black 15%);
		transform: scale(1.05);
	}
</style>
