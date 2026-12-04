<!--
	@component
	The research sub-agent's claim check in the reader (SI-551): the item's main claims, each
	supported, disputed or unverified by the other items of its story, with links to those items.
	Check claims runs one now, paid from the reader's AI budget. docs/research.md
-->
<script lang="ts">
	import { HotaruApiError, type ClaimCheck } from '@hotaru/sdk';
	import { CircleHelp, ShieldCheck, ShieldQuestion, ShieldX } from '@lucide/svelte';
	import { resolve } from '$app/paths';
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { api } from './stream.svelte.ts';

	type Props = {
		itemId: string;
		/** The check as the item was loaded. */
		check: ClaimCheck | null | undefined;
		/** Sources of the item's story, its own included: 1 without other coverage. */
		storySize: number;
	};

	let { itemId, check, storySize }: Props = $props();

	// A check run here stands in for the loaded one until the reader moves to another item.
	let fresh = $state<{ itemId: string; check: ClaimCheck } | null>(null);
	let running = $state(false);
	let problem = $state('');
	const shown = $derived(fresh?.itemId === itemId ? fresh.check : (check ?? null));

	async function run() {
		const id = itemId;
		running = true;
		problem = '';
		try {
			const item = await api.researchItem(id);
			if (item.claimCheck) fresh = { itemId: id, check: item.claimCheck };
		} catch (e) {
			if (id !== itemId) return;
			problem =
				e instanceof HotaruApiError && e.detail
					? e.detail
					: 'Couldn’t check the claims. Check the connection and try again.';
		} finally {
			running = false;
		}
	}

	const VERDICT = {
		supported: { label: 'Supported', icon: ShieldCheck },
		disputed: { label: 'Disputed', icon: ShieldX },
		unverified: { label: 'Unverified', icon: ShieldQuestion }
	} as const;
</script>

<section class="claims" aria-labelledby="reader-claims">
	<h2 id="reader-claims">Claim check</h2>
	{#if shown}
		{#if shown.summary}<p class="verdict">{shown.summary}</p>{/if}
		<ul>
			{#each shown.claims as claim, i (i)}
				{@const verdict = VERDICT[claim.verdict]}
				<li class={claim.verdict}>
					<span class="badge"><verdict.icon aria-hidden="true" />{verdict.label}</span>
					<p class="claim">{claim.text}</p>
					{#if claim.note}<p class="note">{claim.note}</p>{/if}
					{#if claim.sources.length}
						<ul class="sources" aria-label="Sources">
							{#each claim.sources as source (source.itemId)}
								<li>
									<a href={resolve('/(app)/items/[id]', { id: source.itemId })}
										>{source.sourceTitle}: {source.title}</a
									>
								</li>
							{/each}
						</ul>
					{/if}
				</li>
			{/each}
		</ul>
		<p class="meta">
			Checked against {shown.sourceCount}
			{shown.sourceCount === 1 ? 'other source' : 'other sources'}{shown.trigger === 'auto'
				? ', as one of your top items'
				: ''}.
		</p>
	{:else}
		<p class="meta">
			<CircleHelp aria-hidden="true" />
			{storySize > 1
				? 'Not checked yet. The agent compares the item’s main claims with the other sources of its story.'
				: 'No other source reported this yet, so every claim would come back unverified.'}
		</p>
	{/if}
	{#if problem}<p class="problem" role="alert">{problem}</p>{/if}
	{#if aiOff()}
		<AiOff lead="Claim checks are off." />
	{:else}
		<Button variant="ghost" size="sm" loading={running} onclick={run}>
			{#snippet icon()}<ShieldCheck />{/snippet}
			{shown ? 'Check again' : 'Check claims'}
		</Button>
	{/if}
</section>

<style>
	.claims {
		display: grid;
		gap: var(--space-3);
		margin-block: var(--space-5);
		padding: var(--space-4);
		background: var(--night-1);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
	}

	h2 {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium, 500);
	}

	ul {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.verdict,
	.claim {
		margin: 0;
	}

	.badge {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		color: var(--ink-3);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium, 500);
	}

	.badge :global(svg) {
		width: 14px;
		height: 14px;
	}

	.supported .badge {
		color: var(--firefly-line);
	}

	.disputed .badge {
		color: var(--ember);
	}

	.note,
	.meta {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.meta :global(svg) {
		width: 14px;
		height: 14px;
		vertical-align: -2px;
	}

	.sources {
		gap: var(--space-1);
		font-size: var(--text-sm);
	}

	.problem {
		margin: 0;
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.claims > :global(button) {
		justify-self: start;
	}
</style>
