<!--
	@component
	Offers the new version after a deploy (SI-581). SvelteKit notices it: it asks for the deployed
	version every few minutes (version.pollInterval in vite.config.ts), when the tab comes back into
	view, and on every response from the server. Reload loads the new version, service worker
	included (#lib/update.ts). The prompt doesn't take focus, so it never interrupts typing; what
	is being written in the agent chat stays across the reload (ChatPanel).
-->
<script lang="ts">
	import { RefreshCw, X } from '@lucide/svelte';
	import { updated } from '$app/state';
	import Button from '#lib/components/ui/Button.svelte';
	import { reloadIntoNewVersion } from '#lib/update.ts';

	type Props = {
		/** False where there is no rail or tab bar to keep clear of (the sign-in pages). */
		rail?: boolean;
	};

	let { rail = true }: Props = $props();

	let later = $state(false);
	let reloading = $state(false);

	async function reload() {
		reloading = true;
		await reloadIntoNewVersion({
			workers: 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
			reload: () => location.reload(),
			reloadsOnTakeover: 'reloadsOnTakeover' in document.documentElement.dataset
		});
	}

	function keydown(event: KeyboardEvent) {
		if (event.key === 'Escape') later = true;
	}
</script>

<!--
	Always in the page, so screen readers announce the prompt when it appears. A live region without
	the status role: pages show their own status messages.
-->
<div class={['update', { bare: !rail }]} aria-live="polite">
	{#if updated.current && !later}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="card" onkeydown={keydown}>
			<p>A new version of Hotaru is available.</p>
			<div class="actions">
				<Button variant="primary" size="sm" loading={reloading} onclick={reload}>
					{#snippet icon()}<RefreshCw />{/snippet}
					Reload
				</Button>
				<Button
					variant="ghost"
					size="sm"
					aria-label="Later"
					title="Later (Esc)"
					onclick={() => (later = true)}
				>
					{#snippet icon()}<X />{/snippet}
				</Button>
			</div>
		</div>
	{/if}
</div>

<style>
	/* Bottom right: the rail and the agent panel are on the left. */
	.update {
		position: fixed;
		right: max(var(--space-5), env(safe-area-inset-right));
		bottom: max(var(--space-5), env(safe-area-inset-bottom));
		z-index: 30;
		max-width: calc(100vw - var(--rail-width) - 2 * var(--space-5));
	}

	.bare {
		max-width: calc(100vw - 2 * var(--space-5));
	}

	.card {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
		color: var(--ink);
		background: var(--glass);
		backdrop-filter: blur(14px) saturate(1.2);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-l);
		box-shadow: var(--shadow-raised), var(--lit-float);
		animation: rise var(--duration) var(--ease-out);
	}

	p {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}

	.actions {
		display: flex;
		flex-shrink: 0;
		gap: var(--space-1);
	}

	/* The ghost close button carries only its icon. */
	.actions :global(.ghost) {
		padding: 0 var(--space-2);
	}

	.actions :global(.ghost .icon) {
		margin-left: 0;
	}

	@keyframes rise {
		from {
			opacity: 0;
			transform: translateY(6px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.card {
			animation: none;
		}
	}

	/* Phones: across the page, above the tab bar. */
	@media (max-width: 719px) {
		.update {
			left: max(var(--space-3), env(safe-area-inset-left));
			right: max(var(--space-3), env(safe-area-inset-right));
			bottom: calc(var(--tab-bar-height) + env(safe-area-inset-bottom) + var(--space-3));
			max-width: none;
		}

		/* No tab bar on the sign-in pages. */
		.bare {
			bottom: max(var(--space-3), env(safe-area-inset-bottom));
		}

		.card {
			justify-content: space-between;
		}
	}
</style>
