<!--
	@component
	An item's answers to the user's own checks (SI-567): one icon per check, in the color of its
	answer. A check that doesn't apply to the item shows nothing. The name and the value in words
	are in each icon's tooltip, read aloud in full, and a tap shows them under the icons, so they
	work on the iPad too. Color is never the only signal. docs/checks.md
-->
<script lang="ts">
	import type { CheckAnswer } from '@hotaru/sdk';
	import { answerColor, answerText, shows } from './answers.ts';
	import { checks } from './context.ts';
	import { checkIcons } from './icons.ts';

	type Props = { answers: CheckAnswer[] | undefined };

	let { answers }: Props = $props();

	const definitions = checks();

	const shown = $derived(
		(answers ?? []).flatMap((answer) => {
			const check = definitions().find((c) => c.id === answer.checkId);
			if (!check || !shows(answer)) return [];
			const text = answerText(check, answer);
			return [
				{
					id: check.id,
					name: check.name,
					question: check.question,
					icon: checkIcons[check.icon],
					color: answerColor(check, answer),
					text
				}
			];
		})
	);

	let open = $state<string | null>(null);
	const opened = $derived(shown.find((s) => s.id === open));
</script>

{#if shown.length}
	<div class="checks">
		<p class="icons">
			{#each shown as check (check.id)}
				<button
					type="button"
					class={['check', { open: open === check.id }]}
					style:color={check.color}
					title="{check.name}: {check.text}"
					aria-label="{check.name}: {check.text}"
					aria-expanded={open === check.id}
					onclick={() => (open = open === check.id ? null : check.id)}
				>
					<check.icon class="icon" aria-hidden="true" />
				</button>
			{/each}
		</p>
		{#if opened}
			<p class="detail" aria-live="polite">
				<strong>{opened.name}:</strong>
				{opened.text}. <span class="question">{opened.question}</span>
			</p>
		{/if}
	</div>
{/if}

<style>
	.checks {
		position: relative;
		z-index: 1;
		display: grid;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--ink-3);
	}

	.icons {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1);
		margin: 0;
	}

	/* The visible box stays small; the full touch target is an invisible layer around it. */
	.check {
		position: relative;
		display: inline-grid;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		margin: -0.125rem 0;
		padding: 0;
		font: inherit;
		background: transparent;
		border: 1px solid transparent;
		border-radius: var(--radius-m);
		cursor: pointer;
		transition: background-color var(--duration-fast) var(--ease-out);
	}

	.check::before {
		content: '';
		position: absolute;
		inset: calc((1.75rem - var(--hit)) / 2);
	}

	.check:hover,
	.check.open {
		background: var(--night-3);
	}

	.check.open {
		border-color: var(--line-strong);
	}

	.check :global(.icon) {
		width: 1rem;
		height: 1rem;
	}

	.detail {
		margin: 0;
		color: var(--ink-2);
	}

	.detail strong {
		font-weight: var(--weight-medium);
		color: var(--ink);
	}

	.question {
		color: var(--ink-3);
	}
</style>
