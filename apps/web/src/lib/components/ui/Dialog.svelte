<!--
	@component
	A modal dialog on the native `<dialog>` element: focus trap, Escape and the top layer come
	from the browser. Use it only when the user must decide before going on (a destructive
	confirmation); everything else belongs inline.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	type Props = {
		open?: boolean;
		title: string;
		/** Buttons at the bottom, usually Cancel and the action. */
		actions?: Snippet;
		children?: Snippet;
		onclose?: () => void;
	};

	let { open = $bindable(false), title, actions, children, onclose }: Props = $props();

	let dialog: HTMLDialogElement;
	const id = $props.id();

	$effect(() => {
		if (open && !dialog.open) dialog.showModal();
		if (!open && dialog.open) dialog.close();
	});

	function closed() {
		open = false;
		onclose?.();
	}

	/** A click on the backdrop (the dialog element itself, outside the panel) closes it. */
	function backdrop(event: MouseEvent) {
		if (event.target === dialog) dialog.close();
	}
</script>

<!-- Escape closes natively; the click only adds a backdrop dismiss. -->
<dialog bind:this={dialog} aria-labelledby={id} onclose={closed} onclick={backdrop}>
	<div class="panel">
		<h2 {id}>{title}</h2>
		{#if children}<div class="body">{@render children()}</div>{/if}
		{#if actions}<div class="actions">{@render actions()}</div>{/if}
	</div>
</dialog>

<style>
	dialog {
		width: min(28rem, calc(100vw - 2 * var(--space-4)));
		max-height: calc(100dvh - 2 * var(--space-6));
		padding: 0;
		color: var(--ink);
		background: var(--night-2);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-l);
		box-shadow: var(--shadow-raised);
		opacity: 0;
		transform: translateY(8px) scale(0.98);
		transition:
			opacity var(--duration) var(--ease-out),
			transform var(--duration) var(--ease-out),
			overlay var(--duration) allow-discrete,
			display var(--duration) allow-discrete;
	}

	dialog[open] {
		opacity: 1;
		transform: none;
	}

	@starting-style {
		dialog[open] {
			opacity: 0;
			transform: translateY(8px) scale(0.98);
		}
	}

	dialog::backdrop {
		background: transparent;
		backdrop-filter: blur(0);
		transition:
			background-color var(--duration) var(--ease-out),
			backdrop-filter var(--duration) var(--ease-out),
			overlay var(--duration) allow-discrete,
			display var(--duration) allow-discrete;
	}

	dialog[open]::backdrop {
		background: var(--backdrop);
		backdrop-filter: blur(3px);
	}

	@starting-style {
		dialog[open]::backdrop {
			background: transparent;
			backdrop-filter: blur(0);
		}
	}

	.panel {
		display: grid;
		gap: var(--space-4);
		padding: var(--space-5);
	}

	.body {
		color: var(--ink-2);
		display: grid;
		gap: var(--space-3);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--space-2);
		margin-top: var(--space-2);
	}

	/* On phones the dialog sits at the bottom, within thumb reach. */
	@media (max-width: 719px) {
		dialog {
			margin-bottom: max(var(--space-4), env(safe-area-inset-bottom));
		}

		.actions {
			flex-direction: column-reverse;
		}

		.actions :global(.button) {
			width: 100%;
		}
	}
</style>
