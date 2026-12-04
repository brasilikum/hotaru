<!--
	@component
	The band along the top edge. At night: late blue fading into night, a faint afterglow at the
	horizon, reeds in silhouette, and fireflies drifting above them. By day: a summer sky with a
	sun haze, grass in two greens, and butterflies. Content sits on top.
-->
<script lang="ts" module>
	/**
	 * Reed silhouettes along the bottom edge, generated once from a fixed seed so the server
	 * and the browser draw the same blades. The seed and density let a second, denser layer sit
	 * behind the first (by day; at night it is transparent).
	 */
	function reeds(width: number, height: number, seed = 7, density = 1) {
		const random = () => {
			seed = (seed * 16807) % 2147483647;
			return seed / 2147483647;
		};
		let path = '';
		for (let x = -4; x < width; x += (3 + random() * 9) / density) {
			const tall = random() < 0.12;
			const h = tall ? height * (0.75 + random() * 0.25) : height * (0.2 + random() * 0.45);
			const lean = (random() - 0.4) * h * 0.5;
			const base = 1.2 + random() * 1.6;
			const tipX = x + lean;
			const tipY = height - h;
			path +=
				`M${x.toFixed(1)} ${height}` +
				`Q${(x + lean * 0.35).toFixed(1)} ${(height - h * 0.55).toFixed(1)} ${tipX.toFixed(1)} ${tipY.toFixed(1)}` +
				`Q${(x + base + lean * 0.3).toFixed(1)} ${(height - h * 0.5).toFixed(1)} ${(x + base * 2).toFixed(1)} ${height}Z`;
		}
		return path;
	}

	const REEDS = reeds(2400, 26);
	const REEDS_BACK = reeds(2400, 26, 1931, 1.3);
</script>

<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { preferences } from '#lib/preferences.svelte.ts';
	import Butterflies from './Butterflies.svelte';
	import Fireflies from './Fireflies.svelte';

	type Props = { children?: Snippet; class?: string };
	let { children, class: className }: Props = $props();

	// The server cannot know the device's theme, so the creatures wait for the browser.
	let mounted = $state(false);
	onMount(() => (mounted = true));
</script>

<div class={['band', className]}>
	{#if mounted && preferences.appearance === 'day'}
		<Butterflies />
	{:else}
		<Fireflies />
	{/if}
	<svg
		class="reeds"
		viewBox="0 0 2400 26"
		preserveAspectRatio="xMinYMax slice"
		aria-hidden="true"
		focusable="false"
	>
		<path class="back" d={REEDS_BACK} transform="translate(-7 -3)" />
		<path class="front" d={REEDS} />
	</svg>
	<div class="content">{@render children?.()}</div>
</div>

<style>
	.band {
		position: relative;
		isolation: isolate;
		overflow: hidden;
		background:
			var(--band-glow),
			linear-gradient(180deg, var(--dusk-high) 0%, var(--dusk-mid) 58%, var(--night-1) 100%);
	}

	.reeds {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		width: 100%;
		height: 22px;
		z-index: 1;
		pointer-events: none;
	}

	.reeds .back {
		fill: var(--grass-back);
	}

	.reeds .front {
		fill: var(--grass-front);
	}

	.content {
		position: relative;
		z-index: 2;
		height: 100%;
	}
</style>
