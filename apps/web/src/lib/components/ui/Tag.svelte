<!--
	@component
	A short label: a status, a folder, a score. `signal` is the only tone that glows.
	`dot` adds a small light before the text; it is decorative, the text carries the meaning.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	type Props = HTMLAttributes<HTMLSpanElement> & {
		tone?: 'neutral' | 'signal' | 'lantern' | 'ember' | 'quiet';
		dot?: boolean;
		children: Snippet;
	};

	let { tone = 'neutral', dot = false, class: className, children, ...rest }: Props = $props();
</script>

<span class={['tag', tone, className]} {...rest}
	>{#if dot}<span class="dot" aria-hidden="true"></span>{/if}{@render children()}</span
>

<style>
	.tag {
		--tag-fg: var(--ink-2);
		--tag-bg: var(--night-3);
		display: inline-flex;
		align-items: center;
		gap: 0.45em;
		height: 1.6rem;
		padding: 0 0.6rem;
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		line-height: 1;
		white-space: nowrap;
		color: var(--tag-fg);
		background: var(--tag-bg);
		border-radius: var(--radius-full);
	}

	.signal {
		--tag-fg: var(--firefly-line);
		--tag-bg: var(--firefly-soft);
	}

	.lantern {
		--tag-fg: var(--lantern);
		--tag-bg: var(--lantern-soft);
	}

	.ember {
		--tag-fg: var(--ember);
		--tag-bg: var(--ember-soft);
	}

	.quiet {
		--tag-fg: var(--ink-3);
		--tag-bg: transparent;
		box-shadow: inset 0 0 0 1px var(--line-strong);
	}

	.dot {
		width: 6px;
		height: 6px;
		border-radius: var(--radius-full);
		background: currentColor;
		flex: none;
	}

	.signal .dot {
		box-shadow:
			0 0 6px 1px var(--firefly-glow),
			var(--lit-edge);
		animation: glow 2.6s ease-in-out infinite;
	}

	@keyframes glow {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.45;
		}
	}
</style>
