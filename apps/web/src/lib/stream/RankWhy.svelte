<!--
	@component
	"Why am I seeing this?" in the For you order (SI-542): the parts of an item's rank, in points,
	each with what it comes from. Closed, it is one small "Why?" in the card's foot. docs/ranking.md
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import type { RankBreakdown, StreamItem } from '@hotaru/sdk';

	type Props = {
		item: Pick<
			StreamItem,
			'keywords' | 'sourceWeight' | 'signal' | 'facts' | 'hype' | 'storySize' | 'publishedAt'
		>;
		rank: RankBreakdown;
	};

	let { item, rank }: Props = $props();

	/** "+1.4", "−0.5", "0": points with a sign, to one decimal. */
	function points(value: number) {
		const rounded = Math.round(value * 10) / 10;
		if (rounded === 0) return '0';
		return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(1)}`;
	}

	const signed = (weight: number) => (weight > 0 ? `+${weight}` : weight < 0 ? `−${-weight}` : '0');
	const score = (value: number | null) =>
		value === null ? 'no score' : String(Math.round(value * 100));

	const sourceWeights: [number, string][] = [
		[0.25, 'Much less'],
		[0.5, 'Less'],
		[1, 'Neutral'],
		[1.5, 'More'],
		[2, 'Much more']
	];
	/** The source weight's nearest step, as the Sources page names it. */
	const sourceStep = (weight: number) =>
		sourceWeights.reduce((best, step) =>
			Math.abs(step[0] - weight) < Math.abs(best[0] - weight) ? step : best
		)[1];

	const parts = $derived.by(() => {
		const counted = item.keywords.filter((k) => !k.paused && k.weight !== 0);
		return [
			{
				name: 'Keywords',
				value: rank.keywords,
				from: counted.length
					? counted.map((k) => `${k.name} ${signed(k.weight)}`).join(', ')
					: 'none weighed'
			},
			{ name: 'Source', value: rank.source, from: sourceStep(item.sourceWeight) },
			{ name: 'Signal', value: rank.signal, from: score(item.signal) },
			{ name: 'Facts', value: rank.facts, from: score(item.facts) },
			{ name: 'Hype', value: rank.hype, from: score(item.hype) },
			{
				name: 'Story',
				value: rank.story,
				from: item.storySize > 1 ? `${item.storySize} sources` : 'one source'
			},
			{ name: 'Freshness', value: rank.freshness, from: 'its age' }
		];
	});
</script>

<details class="why">
	<summary title="Why am I seeing this?"
		>Why? <span class="total">{points(rank.total)}</span></summary
	>
	<div class="panel">
		<table>
			<caption>Why this item ranks here</caption>
			<tbody>
				{#each parts as part (part.name)}
					<tr class={{ up: part.value >= 0.05, down: part.value <= -0.05 }}>
						<th scope="row">{part.name}</th>
						<td class="value">{points(part.value)}</td>
						<td class="from">{part.from}</td>
					</tr>
				{/each}
			</tbody>
			<tfoot>
				<tr>
					<th scope="row">Rank</th>
					<td class="value">{points(rank.total)}</td>
					<td class="from">points; one point doubles an item’s standing</td>
				</tr>
			</tfoot>
		</table>
		<p class="note">
			<a href={resolve('/(app)/settings/ranking')}>How much each part counts</a>
		</p>
	</div>
</details>

<style>
	/* Above a card's stretched reader link, like the keyword chips. */
	.why {
		position: relative;
		z-index: 1;
		font-size: var(--text-xs);
		color: var(--ink-3);
	}

	summary {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		height: 1.5rem;
		cursor: pointer;
		list-style: none;
	}

	summary::-webkit-details-marker {
		display: none;
	}

	summary:hover,
	summary:focus-visible,
	.why[open] summary {
		color: var(--ink);
	}

	.total {
		font-variant-numeric: tabular-nums;
		color: var(--ink-2);
	}

	.panel {
		margin-top: var(--space-2);
		padding: var(--space-3);
		background: var(--night-3);
		border-radius: var(--radius-m);
	}

	table {
		border-collapse: collapse;
	}

	caption {
		margin-bottom: var(--space-2);
		text-align: left;
		color: var(--ink-2);
		font-weight: var(--weight-medium);
	}

	th,
	td {
		padding: 0.1rem var(--space-3) 0.1rem 0;
		text-align: left;
		font-weight: normal;
		vertical-align: baseline;
	}

	.value {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	.up .value {
		color: var(--firefly-line);
	}

	.down .value {
		color: var(--ember);
	}

	tfoot th,
	tfoot .value {
		color: var(--ink);
		font-weight: var(--weight-medium);
		border-top: 1px solid var(--line);
	}

	tfoot td,
	tfoot th {
		padding-top: var(--space-1);
	}

	.from {
		color: var(--ink-3);
	}

	.note {
		margin: var(--space-2) 0 0;
	}
</style>
