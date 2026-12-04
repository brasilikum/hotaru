<!--
	@component
	After a downvote (SI-544): an optional quick reason. A chosen reason closes the row, as does
	Skip; the feedback loop (SI-546) learns from the reasons it gets.
-->
<script lang="ts">
	import { VOTE_REASONS, type VoteReason } from '@hotaru/sdk';
	import { X } from '@lucide/svelte';
	import { VOTE_REASON_LABELS } from './stream.svelte.ts';

	type Props = {
		onreason: (reason: VoteReason) => void;
		onskip: () => void;
	};

	let { onreason, onskip }: Props = $props();
</script>

<div class="why" role="group" aria-label="Why less of this?">
	<span class="ask">Less of this. Why?</span>
	{#each VOTE_REASONS as reason (reason)}
		<button type="button" class="reason" onclick={() => onreason(reason)}>
			{VOTE_REASON_LABELS[reason]}
		</button>
	{/each}
	<button type="button" class="skip" onclick={onskip} aria-label="Skip" title="Skip">
		<X aria-hidden="true" />
	</button>
</div>

<style>
	/* Above the card's stretched reader link, like the actions. */
	.why {
		position: relative;
		z-index: 1;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.ask {
		margin-right: var(--space-1);
	}

	.reason {
		min-height: var(--hit);
		padding: 0 var(--space-3);
		font: inherit;
		color: var(--ink);
		background: var(--night-3);
		border: 1px solid var(--line);
		border-radius: 999px;
		cursor: pointer;
		transition:
			border-color var(--duration-fast) var(--ease-out),
			background-color var(--duration-fast) var(--ease-out);
	}

	.reason:hover {
		border-color: var(--line-strong);
	}

	.skip {
		display: inline-grid;
		place-items: center;
		width: var(--hit);
		height: var(--hit);
		padding: 0;
		color: var(--ink-3);
		background: transparent;
		border: 0;
		border-radius: var(--radius-m);
		cursor: pointer;
	}

	.skip:hover {
		color: var(--ink);
		background: var(--night-3);
	}

	.skip :global(svg) {
		width: 16px;
		height: 16px;
	}
</style>
