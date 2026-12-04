<!--
	@component
	The light that follows a pull from under the band: a ring fills as the finger nears the
	threshold, and the firefly lights once letting go will do something. While the action runs,
	it pulses. Touch feedback only, so it's hidden from screen readers; buttons and keys do the
	same things.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { PULL_THRESHOLD, type Pull } from './pull.svelte.ts';

	type Props = {
		pull: Pull;
		/** What happens on letting go, e.g. "Release to load new items". */
		label: string;
		icon: Snippet;
		/** The pull found nothing to do: the light goes out while the label says so. */
		quiet?: boolean;
	};

	let { pull, label, icon, quiet = false }: Props = $props();

	const SIZE = 40;
	const RADIUS = 17;
	const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
	const progress = $derived(Math.min(1, pull.distance / PULL_THRESHOLD));
</script>

{#if pull.distance > 0 || pull.busy}
	<div
		class={[
			'pull',
			{
				armed: !quiet && (pull.armed || pull.busy),
				busy: !quiet && pull.busy,
				dragging: pull.dragging
			}
		]}
		style:--pull-y="{pull.distance}px"
		style:opacity={pull.busy ? 1 : Math.min(1, progress * 1.4)}
		aria-hidden="true"
		data-testid="pull-indicator"
	>
		<span class="disc">
			<svg viewBox="0 0 {SIZE} {SIZE}" width={SIZE} height={SIZE}>
				<circle class="track" cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} />
				<circle
					class="fill"
					cx={SIZE / 2}
					cy={SIZE / 2}
					r={RADIUS}
					stroke-dasharray={CIRCUMFERENCE}
					stroke-dashoffset={CIRCUMFERENCE * (1 - progress)}
				/>
			</svg>
			<span class="icon">{@render icon()}</span>
		</span>
		<span class="label">{label}</span>
	</div>
{/if}

<style>
	.pull {
		position: fixed;
		top: calc(var(--band-height) + env(safe-area-inset-top));
		left: calc(var(--rail-width) + (100vw - var(--rail-width)) / 2);
		z-index: 25;
		display: grid;
		justify-items: center;
		gap: var(--space-2);
		/* Starts tucked under the band and comes down with the finger. */
		transform: translate(-50%, calc(var(--pull-y) - 44px));
		transition:
			transform var(--duration) var(--ease-out),
			opacity var(--duration) var(--ease-out);
		pointer-events: none;
	}

	/* Under the finger it follows at once; easing only on the way back. */
	.pull.dragging {
		transition: none;
	}

	.disc {
		position: relative;
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		color: var(--ink-3);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-full);
		transition:
			color var(--duration-fast) var(--ease-out),
			box-shadow var(--duration-fast) var(--ease-out);
	}

	svg {
		position: absolute;
		inset: -1px;
		transform: rotate(-90deg);
	}

	circle {
		fill: none;
		stroke-width: 2;
	}

	.track {
		stroke: var(--line-strong);
	}

	.fill {
		stroke: var(--ink-3);
		stroke-linecap: round;
	}

	.icon {
		display: grid;
		place-items: center;
	}

	.icon :global(svg) {
		position: static;
		width: 18px;
		height: 18px;
		transform: none;
	}

	.label {
		padding: 0 var(--space-3);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		line-height: 1.6rem;
		color: var(--ink-2);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-full);
		white-space: nowrap;
	}

	/* Armed: letting go does it. The firefly lights, as on a control that's on. */
	.armed .disc {
		color: var(--firefly-line);
		box-shadow:
			0 0 18px -2px var(--firefly-glow),
			var(--lit-edge),
			var(--lit-float);
	}

	.armed .fill {
		stroke: var(--firefly-line);
	}

	.armed .label {
		color: var(--ink);
	}

	.busy .disc {
		animation: pulse 1s var(--ease-out) infinite alternate;
	}

	@keyframes pulse {
		from {
			box-shadow: 0 0 6px -2px var(--firefly-glow);
		}
	}
</style>
