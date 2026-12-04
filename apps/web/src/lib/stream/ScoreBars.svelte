<!--
	@component
	An item's Signal, Facts and Hype (SI-541) as three small bars, 0–100, each behind an icon instead
	of its name: a bolt for Signal, a checked badge for Facts, a megaphone for Hype. Signal takes the
	firefly light, Hype the lantern (it needs a look), Facts plain ink. The name, number and meaning
	are in each score's tooltip and read aloud in full.

	With `onlabel`, each score is also a toggle for your own label (SI-545): pressed, the icon fills
	and the score is ringed. On a labeled item, an ember dot marks a score the AI sees the other way
	(50 or more is the AI's yes). Unscored, a toggle shows only its icon. docs/labels.md
-->
<script lang="ts">
	import type { ItemLabel, StreamItem } from '@hotaru/sdk';
	import { BadgeCheck, Megaphone, Zap } from '@lucide/svelte';

	type Props = {
		item: Pick<StreamItem, 'signal' | 'facts' | 'hype' | 'labels'>;
		/** Toggles your label; without it, the scores are only shown. */
		onlabel?: (label: ItemLabel) => void;
	};

	let { item, onlabel }: Props = $props();

	/** One icon per score. The user's own checks (SI-567) have theirs: lib/checks/CheckIcons.svelte. */
	const icons = { signal: Zap, facts: BadgeCheck, hype: Megaphone } as const;

	const meaning = {
		signal: 'you can act on it, it’s valuable',
		facts: 'its claims are checkable',
		hype: 'overhyped, marketing'
	} as const;

	const labeled = $derived(item.labels.length > 0);

	const scores = $derived(
		(['signal', 'facts', 'hype'] as const).flatMap((key) => {
			const raw = item[key];
			if (raw === null && !onlabel) return [];
			const name = key[0]!.toUpperCase() + key.slice(1);
			const mine = item.labels.includes(key);
			const value = raw === null ? null : Math.round(raw * 100);
			// A labeled item is your verdict on all three; the AI says yes at 50.
			const disagrees = labeled && raw !== null && mine !== raw >= 0.5;
			const ai = value === null ? 'no AI score' : `${name} ${value}: ${meaning[key]}`;
			const yours = mine ? `You: ${name}` : labeled ? `You: not ${name}` : null;
			return [
				{
					key,
					name,
					icon: icons[key],
					value,
					mine,
					disagrees,
					title: [ai, yours, disagrees ? 'you and the AI disagree' : null]
						.filter(Boolean)
						.join(' · ')
				}
			];
		})
	);
	const scored = $derived(scores.filter((score) => score.value !== null));
</script>

{#snippet bar(score: (typeof scores)[number])}
	<score.icon class="icon" />
	{#if score.value !== null}
		<span class="bar"><span class="fill" style:width="{score.value}%"></span></span>
	{/if}
	{#if score.disagrees}<span class="dot"></span>{/if}
{/snippet}

{#if scores.length}
	<p class="scores">
		{#if scored.length}
			<span class="visually-hidden"
				>{scored.map((score) => `${score.name} ${score.value}`).join(', ')}</span
			>
		{/if}
		{#each scores as score (score.key)}
			{#if onlabel}
				<button
					type="button"
					class={['score', 'toggle', score.key, { mine: score.mine, disagrees: score.disagrees }]}
					title="{score.title}. Label it {score.name}."
					aria-pressed={score.mine}
					aria-label="My label: {score.name}{score.disagrees ? ', the AI disagrees' : ''}"
					onclick={() => onlabel(score.key)}
				>
					{@render bar(score)}
				</button>
			{:else}
				<span
					class={['score', score.key, { mine: score.mine, disagrees: score.disagrees }]}
					title={score.title}
					aria-hidden="true"
				>
					{@render bar(score)}
				</span>
			{/if}
		{/each}
	</p>
{/if}

<style>
	.scores {
		position: relative;
		z-index: 1;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1) var(--space-3);
		margin: 0;
		font-size: var(--text-xs);
		color: var(--ink-3);
	}

	.score {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
	}

	/* A toggle keeps the bar's look, with a touch target around it. */
	.toggle {
		min-height: var(--hit);
		margin: calc((var(--hit) - 1.5rem) / -2) 0;
		padding: 0 var(--space-1);
		color: inherit;
		font: inherit;
		background: transparent;
		border: 1px solid transparent;
		border-radius: var(--radius-m);
		cursor: pointer;
		transition:
			color var(--duration-fast) var(--ease-out),
			background-color var(--duration-fast) var(--ease-out);
	}

	.toggle:hover {
		color: var(--ink);
		background: var(--night-3);
	}

	/* Your label: the icon fills, and the score is ringed. */
	.mine {
		color: var(--ink);
		border-color: var(--line-strong);
	}

	.mine :global(.icon) {
		fill: currentColor;
	}

	.signal.mine {
		color: var(--firefly-line);
	}

	.hype.mine {
		color: var(--lantern);
	}

	.score :global(.icon) {
		flex: none;
		width: 0.875rem;
		height: 0.875rem;
	}

	.bar {
		position: relative;
		width: 2.75rem;
		height: 4px;
		overflow: hidden;
		background: var(--night-4);
		border-radius: var(--radius-full);
	}

	.fill {
		position: absolute;
		inset: 0 auto 0 0;
		background: var(--ink-2);
		border-radius: inherit;
	}

	.signal .fill {
		background: var(--firefly-line);
	}

	.hype .fill {
		background: var(--lantern);
	}

	/* You and the AI see it the other way round. */
	.dot {
		flex: none;
		width: 6px;
		height: 6px;
		background: var(--ember);
		border-radius: var(--radius-full);
	}
</style>
