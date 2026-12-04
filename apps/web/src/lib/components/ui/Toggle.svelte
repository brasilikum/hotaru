<!--
	@component
	An on/off switch. A real checkbox underneath, so it submits with forms and works without JS.
-->
<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	type Props = Omit<HTMLInputAttributes, 'type'> & {
		label: string;
		/** A second line under the label. */
		hint?: string;
		checked?: boolean;
	};

	let { label, hint, checked = $bindable(false), class: className, ...rest }: Props = $props();
</script>

<label class={['toggle', className]}>
	<span class="text">
		<span class="label">{label}</span>
		{#if hint}<span class="hint">{hint}</span>{/if}
	</span>
	<input type="checkbox" role="switch" bind:checked {...rest} />
</label>

<style>
	.toggle {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		min-height: var(--hit);
		cursor: pointer;
	}

	.text {
		display: grid;
		gap: 2px;
	}

	.label {
		font-size: var(--text-base);
		font-weight: var(--weight-medium);
		color: var(--ink);
	}

	.hint {
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
		color: var(--ink-2);
	}

	input {
		appearance: none;
		position: relative;
		flex: none;
		width: 46px;
		height: 28px;
		margin: 0;
		border-radius: var(--radius-full);
		background: var(--night-4);
		box-shadow: inset 0 0 0 1px var(--line-strong);
		cursor: pointer;
		transition:
			background-color var(--duration) var(--ease-out),
			box-shadow var(--duration) var(--ease-out);
	}

	input::before {
		content: '';
		position: absolute;
		top: 3px;
		left: 3px;
		width: 22px;
		height: 22px;
		border-radius: var(--radius-full);
		background: var(--ink-2);
		transition:
			transform var(--duration) var(--ease-out),
			background-color var(--duration) var(--ease-out),
			box-shadow var(--duration) var(--ease-out);
	}

	input:checked {
		background: var(--firefly-soft);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--firefly-line) 40%, transparent);
	}

	input:checked::before {
		transform: translateX(18px);
		background: var(--firefly);
		box-shadow:
			0 0 10px 1px var(--firefly-glow),
			var(--lit-edge);
	}

	input:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
</style>
