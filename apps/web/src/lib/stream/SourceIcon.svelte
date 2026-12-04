<!--
	@component
	A source's favicon, loaded from its own site, with the first letter of its name as the
	fallback. A local favicon cache belongs with the image cache (SI-527).
-->
<script lang="ts">
	type Props = { title: string; siteUrl: string | null; itemUrl?: string | null };
	let { title, siteUrl, itemUrl }: Props = $props();

	function faviconUrl() {
		for (const candidate of [siteUrl, itemUrl]) {
			try {
				if (candidate) return new URL('/favicon.ico', candidate).href;
			} catch {
				// Not a URL; try the next one.
			}
		}
		return null;
	}

	const src = $derived(faviconUrl());
	let failed = $state(false);
	const letter = $derived(
		(title.replace(/^https?:\/\/(www\.)?/, '').match(/[\p{L}\p{N}]/u)?.[0] ?? '·').toUpperCase()
	);
</script>

<span class="icon" aria-hidden="true">
	{#if src && !failed}
		<img
			{src}
			alt=""
			width="16"
			height="16"
			loading="lazy"
			decoding="async"
			referrerpolicy="no-referrer"
			onerror={() => (failed = true)}
		/>
	{:else}
		{letter}
	{/if}
</span>

<style>
	.icon {
		display: inline-grid;
		place-items: center;
		flex: none;
		width: 18px;
		height: 18px;
		overflow: hidden;
		border-radius: 5px;
		background: var(--night-3);
		font-size: 0.625rem;
		font-weight: var(--weight-semibold);
		color: var(--ink-2);
	}

	img {
		width: 16px;
		height: 16px;
		object-fit: contain;
	}
</style>
