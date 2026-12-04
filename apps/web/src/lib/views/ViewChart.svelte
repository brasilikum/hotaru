<!--
	@component
	A chart in a view the agent showed (SI-548): bars for categories, a line for a series over time.
	The agent hands over the labels and numbers; they are drawn, never run. One axis, at most three
	series in the fixed order of the --chart-* tokens, a legend from two series on, the values of a
	column on hover or focus, and the numbers as a table below. docs/views.md
-->
<script lang="ts">
	type Props = {
		kind: 'bar' | 'line';
		labels: string[];
		series: { name: string; values: number[] }[];
		unit: string | null;
		/** Names the chart for screen readers. */
		label: string;
	};

	let { kind, labels, series, unit, label }: Props = $props();

	const COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)'];
	const HEIGHT = 220;
	const PAD = { top: 12, right: 12, bottom: 28, left: 44 };

	let width = $state(600);
	let active = $state<number | null>(null);

	const values = $derived(series.flatMap((s) => s.values));
	const low = $derived(Math.min(0, ...values));
	const high = $derived(Math.max(0, ...values) || 1);

	/** About four round steps from low to high. */
	const ticks = $derived.by(() => {
		const span = high - low || 1;
		const raw = span / 4;
		const magnitude = 10 ** Math.floor(Math.log10(raw));
		const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
		const out: number[] = [];
		for (let t = Math.floor(low / step) * step; t <= high + step / 2; t += step) out.push(t);
		return out;
	});
	const top = $derived(ticks.at(-1) ?? high);
	const bottom = $derived(ticks[0] ?? low);

	const plotWidth = $derived(Math.max(1, width - PAD.left - PAD.right));
	const plotHeight = HEIGHT - PAD.top - PAD.bottom;
	const band = $derived(plotWidth / labels.length);
	const y = (v: number) => PAD.top + ((top - v) / (top - bottom || 1)) * plotHeight;
	const xCenter = (i: number) => PAD.left + band * (i + 0.5);

	const format = (v: number) =>
		`${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ''}`;

	/** Bars of a column side by side, with a 2px gap between them. */
	const barWidth = $derived(Math.max(2, Math.min(28, (band * 0.7) / series.length - 2)));
	const barX = (i: number, s: number) =>
		xCenter(i) - (series.length * (barWidth + 2) - 2) / 2 + s * (barWidth + 2);

	/** A bar from the baseline, its free end rounded. */
	function barPath(i: number, s: number, v: number) {
		const x = barX(i, s);
		const base = y(0);
		const end = y(v);
		const r = Math.min(4, barWidth / 2, Math.abs(base - end));
		if (v >= 0)
			return `M${x},${base}V${end + r}Q${x},${end} ${x + r},${end}H${x + barWidth - r}Q${x + barWidth},${end} ${x + barWidth},${end + r}V${base}Z`;
		return `M${x},${base}V${end - r}Q${x},${end} ${x + r},${end}H${x + barWidth - r}Q${x + barWidth},${end} ${x + barWidth},${end - r}V${base}Z`;
	}

	const linePoints = (s: { values: number[] }) =>
		s.values.map((v, i) => `${xCenter(i)},${y(v)}`).join(' ');

	/** Every label shown when there's room, else every nth. */
	const labelEvery = $derived(Math.max(1, Math.ceil(labels.length / Math.max(1, plotWidth / 56))));

	/** The readout beside its column, not over the marks: right of it, or left near the edge. */
	const tooltipSide = $derived(
		active !== null && xCenter(active) > width - 180 ? ('left' as const) : ('right' as const)
	);
	const tooltipX = $derived(
		active === null
			? 0
			: tooltipSide === 'right'
				? xCenter(active) + band / 2 + 4
				: xCenter(active) - band / 2 - 4
	);
</script>

<figure class="chart">
	{#if series.length > 1}
		<ul class="legend" aria-label="Series">
			{#each series as s, index (index)}
				<li><span class="swatch" style:background={COLORS[index]}></span>{s.name}</li>
			{/each}
		</ul>
	{/if}
	<div class="plot" bind:clientWidth={width}>
		<svg {width} height={HEIGHT} role="img" aria-label={label}>
			{#each ticks as tick (tick)}
				<line class="grid" x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} />
				<text class="axis" x={PAD.left - 6} y={y(tick)} dy="0.32em" text-anchor="end"
					>{tick.toLocaleString(undefined, { maximumFractionDigits: 2 })}</text
				>
			{/each}
			<line class="baseline" x1={PAD.left} x2={width - PAD.right} y1={y(0)} y2={y(0)} />

			{#each labels as name, i (i)}
				{#if i % labelEvery === 0}
					<text class="axis" x={xCenter(i)} y={HEIGHT - 8} text-anchor="middle"
						>{name.length > 12 ? `${name.slice(0, 11)}…` : name}</text
					>
				{/if}
			{/each}

			{#if kind === 'bar'}
				{#each series as s, index (index)}
					{#each s.values as v, i (i)}
						<path
							d={barPath(i, index, v)}
							fill={COLORS[index]}
							opacity={active === null || active === i ? 1 : 0.45}
						/>
					{/each}
				{/each}
			{:else}
				{#if active !== null}
					<line
						class="crosshair"
						x1={xCenter(active)}
						x2={xCenter(active)}
						y1={PAD.top}
						y2={y(bottom)}
					/>
				{/if}
				{#each series as s, index (index)}
					<polyline points={linePoints(s)} fill="none" stroke={COLORS[index]} stroke-width="2" />
					{#if active !== null}
						<circle
							cx={xCenter(active)}
							cy={y(s.values[active]!)}
							r="4"
							fill={COLORS[index]}
							stroke="var(--night-1)"
							stroke-width="2"
						/>
					{/if}
				{/each}
			{/if}

			<!-- A hit area per column, larger than its marks; the values show in the readout. -->
			{#each { length: labels.length }, i (i)}
				<rect
					class="hit"
					x={PAD.left + band * i}
					y={PAD.top}
					width={band}
					height={plotHeight}
					role="presentation"
					onpointerenter={() => (active = i)}
					onpointerleave={() => (active = null)}
				/>
			{/each}
		</svg>
		{#if active !== null}
			<div
				class={['tooltip', tooltipSide]}
				style:left={tooltipSide === 'right' ? `${tooltipX}px` : undefined}
				style:right={tooltipSide === 'left' ? `${width - tooltipX}px` : undefined}
				aria-hidden="true"
			>
				<strong>{labels[active]}</strong>
				{#each series as s, index (index)}
					<span>
						{#if series.length > 1}<span class="swatch" style:background={COLORS[index]}
							></span>{`${s.name}: `}{/if}{format(s.values[active]!)}
					</span>
				{/each}
			</div>
		{/if}
	</div>
	<details>
		<summary>Numbers</summary>
		<table>
			<thead>
				<tr>
					<th scope="col"></th>
					{#each series as s, index (index)}<th scope="col">{s.name}</th>{/each}
				</tr>
			</thead>
			<tbody>
				{#each labels as name, i (i)}
					<tr>
						<th scope="row">{name}</th>
						{#each series as s, index (index)}<td>{format(s.values[i]!)}</td>{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</details>
</figure>

<style>
	.chart {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-2);
		margin: 0;
	}

	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		color: var(--ink-2);
		font-size: var(--text-xs);
		list-style: none;
	}

	.legend li {
		display: flex;
		align-items: center;
		gap: var(--space-1);
	}

	.swatch {
		display: inline-block;
		width: 10px;
		height: 10px;
		margin-right: var(--space-1);
		border-radius: 3px;
	}

	.plot {
		position: relative;
		width: 100%;
	}

	svg {
		display: block;
		overflow: visible;
	}

	.grid {
		stroke: var(--line);
	}

	.baseline {
		stroke: var(--line-strong);
	}

	.crosshair {
		stroke: var(--line-strong);
	}

	.axis {
		fill: var(--ink-3);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}

	.hit {
		fill: transparent;
	}

	.tooltip {
		position: absolute;
		top: 4px;
		display: grid;
		gap: 2px;
		padding: var(--space-2) var(--space-3);
		color: var(--ink);
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		pointer-events: none;
		background: var(--night-4);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-s);
		box-shadow: var(--shadow-raised);
	}

	details summary {
		color: var(--ink-3);
		font-size: var(--text-xs);
		cursor: pointer;
	}

	table {
		margin-top: var(--space-2);
		border-collapse: collapse;
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
	}

	th,
	td {
		padding: var(--space-1) var(--space-3);
		text-align: right;
		border-bottom: 1px solid var(--line);
	}

	th[scope='row'] {
		color: var(--ink-2);
		font-weight: var(--weight-regular);
		text-align: left;
	}
</style>
