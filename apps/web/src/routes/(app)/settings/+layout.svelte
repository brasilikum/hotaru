<!--
	@component
	Every settings page links back to the Settings overview: the rail lists only Settings, so
	without it the way back is the browser's.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { ArrowLeft } from '@lucide/svelte';

	let { children } = $props();

	const overview = resolve('/(app)/settings');
	const nested = $derived(page.url.pathname !== overview);
</script>

{#if nested}
	<nav class="back" aria-label="Breadcrumb">
		<a href={overview}><ArrowLeft aria-hidden="true" />Settings</a>
	</nav>
{/if}
{@render children()}

<style>
	/* Lined up with the page's own column. */
	.back {
		max-width: var(--content-max);
		margin: 0 auto var(--space-4);
	}

	a {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 44px;
		font-size: var(--text-sm);
		color: var(--ink-2);
		text-decoration: none;
	}

	a:hover {
		color: var(--ink);
	}

	a :global(svg) {
		width: 16px;
		height: 16px;
	}
</style>
