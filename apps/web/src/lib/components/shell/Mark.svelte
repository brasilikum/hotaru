<!--
	@component
	The Hotaru mark: one firefly light, the name, and 蛍. `compact` keeps only the light and
	the kanji, for the narrow rail.
-->
<script lang="ts">
	type Props = { compact?: boolean; size?: 'md' | 'lg' };
	let { compact = false, size = 'md' }: Props = $props();
</script>

<span class={['mark', size, { compact }]}>
	<span class="light" aria-hidden="true"></span>
	{#if !compact}<span class="name">hotaru</span>{/if}
	<span class="kanji" lang="ja" aria-hidden={!compact}>蛍</span>
</span>

<style>
	.mark {
		display: inline-flex;
		align-items: center;
		gap: 0.6em;
		font-size: var(--text-md);
		line-height: 1;
		color: var(--ink);
	}

	.lg {
		font-size: var(--text-2xl);
	}

	.light {
		width: 0.42em;
		height: 0.42em;
		border-radius: var(--radius-full);
		background: radial-gradient(circle, var(--mark-core) 0%, var(--firefly) 55%);
		/* At night a glow; by day the glow is transparent and a crisp edge holds the dot. */
		box-shadow:
			0 0 0.5em 0.1em var(--firefly-glow),
			0 0 1.4em 0.3em color-mix(in srgb, var(--firefly-glow) 40%, transparent),
			0 0 0 1.5px color-mix(in srgb, var(--firefly-line) var(--mark-edge, 0%), transparent);
		flex: none;
	}

	.name {
		font-weight: var(--weight-semibold);
		letter-spacing: -0.01em;
	}

	.kanji {
		font-family: var(--font-mincho);
		font-weight: 600;
		color: var(--ink-2);
	}
</style>
