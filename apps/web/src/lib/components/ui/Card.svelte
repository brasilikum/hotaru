<!--
	@component
	A raised surface for one group of content. Never put a card inside a card.
	`interactive` adds hover feedback for cards that are themselves a link target.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	type Props = HTMLAttributes<HTMLElement> & {
		element?: 'section' | 'article' | 'div' | 'li';
		padding?: 'md' | 'lg';
		interactive?: boolean;
		children: Snippet;
	};

	let {
		element = 'section',
		padding = 'md',
		interactive = false,
		class: className,
		children,
		...rest
	}: Props = $props();
</script>

<svelte:element this={element} class={['card', padding, { interactive }, className]} {...rest}>
	{@render children()}
</svelte:element>

<style>
	.card {
		display: grid;
		gap: var(--space-4);
		align-content: start;
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
	}

	.md {
		padding: var(--space-5);
	}

	.lg {
		padding: var(--space-6);
	}

	@media (max-width: 719px) {
		.md,
		.lg {
			padding: var(--space-4);
		}
	}

	.interactive {
		transition:
			background-color var(--duration-fast) var(--ease-out),
			border-color var(--duration-fast) var(--ease-out);
	}

	.interactive:hover {
		background: var(--night-3);
		border-color: var(--line-strong);
	}
</style>
