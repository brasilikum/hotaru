<!--
	@component
	The one button. `primary` is the firefly light: use it for the single main action of a view.
	With `href` it renders a link that looks like a button.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

	type Common = {
		variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
		size?: 'md' | 'sm';
		/** Shows a pulse and blocks the button while a request runs. */
		loading?: boolean;
		/** An icon before the label, usually a Lucide component. */
		icon?: Snippet;
		children?: Snippet;
	};
	type Props = Common &
		((HTMLButtonAttributes & { href?: undefined }) | (HTMLAnchorAttributes & { href: string }));

	let {
		variant = 'secondary',
		size = 'md',
		loading = false,
		icon,
		children,
		class: className,
		...rest
	}: Props = $props();
</script>

{#if rest.href !== undefined}
	<a class={['button', variant, size, className]} {...rest as HTMLAnchorAttributes}>
		{#if icon}<span class="icon" aria-hidden="true">{@render icon()}</span>{/if}
		{@render children?.()}
	</a>
{:else}
	{@const attrs = rest as HTMLButtonAttributes}
	<button
		{...attrs}
		class={['button', variant, size, className]}
		disabled={attrs.disabled || loading}
		aria-busy={loading || undefined}
	>
		{#if loading}
			<span class="pulse" aria-hidden="true"></span>
		{:else if icon}
			<span class="icon" aria-hidden="true">{@render icon()}</span>
		{/if}
		{@render children?.()}
	</button>
{/if}

<style>
	.button {
		--button-bg: var(--night-3);
		--button-fg: var(--ink);
		--button-line: var(--line-strong);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		min-height: var(--hit);
		padding: 0 var(--space-4);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		line-height: 1;
		white-space: nowrap;
		text-decoration: none;
		color: var(--button-fg);
		background: var(--button-bg);
		border: 1px solid var(--button-line);
		border-radius: var(--radius-m);
		cursor: pointer;
		user-select: none;
		touch-action: manipulation;
		transition:
			background-color var(--duration-fast) var(--ease-out),
			border-color var(--duration-fast) var(--ease-out),
			box-shadow var(--duration) var(--ease-out),
			transform var(--duration-fast) var(--ease-out);
	}

	.button:hover {
		--button-bg: var(--night-4);
	}

	.button:active:not(:disabled) {
		transform: scale(0.97);
	}

	.button:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}

	.button[aria-busy='true'] {
		opacity: 0.85;
		cursor: progress;
	}

	.sm {
		min-height: 36px;
		padding: 0 var(--space-3);
		font-size: var(--text-xs);
		border-radius: var(--radius-s);
	}

	/* Keep the 44px touch target on coarse pointers, even for small buttons. */
	@media (pointer: coarse) {
		.sm {
			min-height: var(--hit);
		}
	}

	.primary {
		--button-bg: var(--firefly);
		--button-fg: var(--firefly-ink);
		--button-line: transparent;
		font-weight: var(--weight-semibold);
	}

	.primary:hover {
		--button-bg: var(--firefly-hover);
		box-shadow:
			0 4px 18px -4px var(--firefly-glow),
			var(--lit-edge);
	}

	.ghost {
		--button-bg: transparent;
		--button-line: transparent;
		--button-fg: var(--ink-2);
	}

	.ghost:hover {
		--button-bg: var(--night-3);
		--button-fg: var(--ink);
	}

	.danger {
		--button-bg: var(--ember-soft);
		--button-fg: var(--ember-ink);
		--button-line: var(--ember-line);
	}

	.danger:hover {
		--button-bg: var(--ember-soft-hover);
	}

	.icon {
		display: inline-flex;
		margin-left: calc(var(--space-1) * -1);
	}

	.icon :global(svg) {
		width: 1.15em;
		height: 1.15em;
	}

	.pulse {
		width: 0.5em;
		height: 0.5em;
		border-radius: var(--radius-full);
		background: currentColor;
		animation: pulse 1s var(--ease-out) infinite alternate;
	}

	@keyframes pulse {
		from {
			opacity: 0.25;
		}
		to {
			opacity: 1;
		}
	}
</style>
