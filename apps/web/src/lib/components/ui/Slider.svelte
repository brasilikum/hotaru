<!--
	@component
	A range slider with its label and current value. A native range input underneath, so
	arrow keys, Page Up/Down and touch dragging all work.
-->
<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	type Props = Omit<HTMLInputAttributes, 'type' | 'value'> & {
		label: string;
		value?: number;
		min?: number;
		max?: number;
		step?: number;
		/** How the current value reads, e.g. `(v) => `${v}%``. */
		format?: (value: number) => string;
	};

	let {
		label,
		value = $bindable(0),
		min = 0,
		max = 100,
		step = 1,
		format = String,
		class: className,
		...rest
	}: Props = $props();

	const id = $props.id();
	const fill = $derived(((value - min) / (max - min)) * 100);
</script>

<div class={['slider', className]}>
	<div class="head">
		<label for={id}>{label}</label>
		<output for={id}>{format(value)}</output>
	</div>
	<input
		{id}
		type="range"
		{min}
		{max}
		{step}
		bind:value
		aria-valuetext={format(value)}
		style:--fill="{fill}%"
		{...rest}
	/>
</div>

<style>
	.slider {
		display: grid;
		gap: var(--space-2);
	}

	.head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: var(--space-4);
	}

	label {
		font-size: var(--text-base);
		color: var(--ink);
	}

	output {
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
		color: var(--ink-2);
	}

	input {
		appearance: none;
		width: 100%;
		height: var(--hit);
		margin: 0;
		background: transparent;
		cursor: pointer;
	}

	input::-webkit-slider-runnable-track {
		height: 4px;
		border-radius: var(--radius-full);
		background: linear-gradient(
			to right,
			var(--firefly-line) var(--fill),
			var(--night-4) var(--fill)
		);
	}

	input::-moz-range-track {
		height: 4px;
		border-radius: var(--radius-full);
		background: var(--night-4);
	}

	input::-moz-range-progress {
		height: 4px;
		border-radius: var(--radius-full);
		background: var(--firefly-line);
	}

	input::-webkit-slider-thumb {
		appearance: none;
		width: 22px;
		height: 22px;
		margin-top: -9px;
		border: 0;
		border-radius: var(--radius-full);
		background: var(--firefly);
		box-shadow:
			0 0 12px 1px var(--firefly-glow),
			var(--lit-edge);
		transition: transform var(--duration-fast) var(--ease-out);
	}

	input::-moz-range-thumb {
		width: 22px;
		height: 22px;
		border: 0;
		border-radius: var(--radius-full);
		background: var(--firefly);
		box-shadow:
			0 0 12px 1px var(--firefly-glow),
			var(--lit-edge);
	}

	input:active::-webkit-slider-thumb {
		transform: scale(1.15);
	}

	input:focus-visible {
		outline: none;
	}

	input:focus-visible::-webkit-slider-thumb {
		outline: 2px solid var(--ink);
		outline-offset: 3px;
	}

	input:focus-visible::-moz-range-thumb {
		outline: 2px solid var(--ink);
		outline-offset: 3px;
	}
</style>
