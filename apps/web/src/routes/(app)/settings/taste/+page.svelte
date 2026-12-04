<script lang="ts">
	import { resolve } from '$app/paths';
	import type { TasteChangeRequest } from '@hotaru/sdk';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** Reviews and decisions go through /api/v1/taste. */
	const review = new Submission<{ reviewed: boolean }>();
	const change = new Submission();

	const runReview = review.handle(async () => ({
		reviewed: Boolean((await api.runTasteReview()).review)
	}));

	/** Apply, dismiss or undo: the pressed button says which. */
	function decide(event: SubmitEvent) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget as HTMLFormElement, event.submitter);
		void change.run(async () => {
			await api.decideTasteChange(
				String(fields.get('id')),
				fields.get('action') as TasteChangeRequest['action']
			);
			return true;
		});
	}

	const rate = (value: number | null) => (value === null ? '–' : `${Math.round(value * 100)} %`);
	const day = (date: Date) =>
		date.toLocaleDateString('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });
	const STATUS = { applied: 'Applied', undone: 'Undone', dismissed: 'Dismissed', proposed: '' };
	const votes = (n: number) =>
		`${n > 0 ? '+' : '−'}${Math.abs(n)} vote${Math.abs(n) === 1 ? '' : 's'}`;
</script>

<svelte:head>
	<title>Taste · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Taste</h1>
		<p class="lede">
			Hotaru learns from your votes and labels. Once a day it nudges your
			<a href={resolve('/(app)/settings/keywords')}>keywords</a> and
			<a href={resolve('/(app)/sources')}>sources</a> a little and proposes larger changes for you to
			decide. Your recent likes and dislikes also go to the gate as examples. Every change is listed here
			and can be undone.
		</p>
	</header>

	<Card>
		<h2>How often the AI agrees with your labels</h2>
		<p class="overall">
			<strong>{rate(data.agreement.overall.rate)}</strong>
			<span class="note"
				>{data.agreement.overall.agree} of {data.agreement.overall.total} verdicts, over all
				<a href={resolve('/(app)/settings/labels')}>labels</a></span
			>
		</p>
		<ol class="weeks" aria-label="Agreement per week">
			{#each data.agreementByWeek as week (week.start.getTime())}
				<li title={week.rate === null ? 'No labels' : `${week.agree} of ${week.total}`}>
					<span class="column">
						<span
							class={['fill', { empty: week.rate === null }]}
							style:height="{Math.round((week.rate ?? 0) * 100)}%"
						></span>
					</span>
					<span class="rate">{rate(week.rate)}</span>
					<span class="week">{day(week.start)}</span>
				</li>
			{/each}
		</ol>
		<p class="note">Per week, by when you labeled. More labels make it steadier.</p>
	</Card>

	<section aria-labelledby="proposals">
		<h2 id="proposals">Proposals</h2>
		{#if data.proposals.length}
			<ul class="changes">
				{#each data.proposals as change (change.id)}
					<li>
						<span class="text">{change.text}</span>
						<span class="note"
							>{change.kind === 'keyword' ? 'Keyword' : 'Source'} · {votes(change.votes)}</span
						>
						<form onsubmit={decide} class="buttons">
							<input type="hidden" name="id" value={change.id} />
							<Button size="sm" variant="primary" name="action" value="apply">Apply</Button>
							<Button size="sm" variant="ghost" name="action" value="dismiss">Dismiss</Button>
						</form>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="note">No open proposals. They come when your votes point clearly one way.</p>
		{/if}
	</section>

	<section aria-labelledby="reviews">
		<div class="section-head">
			<h2 id="reviews">Reviews</h2>
			<form onsubmit={runReview}>
				<Button size="sm" disabled={review.pending}>Review now</Button>
			</form>
		</div>
		{#if review.result}
			<p role="status" class="note">
				{review.result.reviewed ? 'Reviewed.' : 'Nothing new since the last review.'}
			</p>
		{/if}
		{#if review.message}<p role="alert" class="error">{review.message}</p>{/if}
		{#if data.reviews.length}
			<ul class="reviews">
				{#each data.reviews as review (review.id)}
					<li>
						<time datetime={review.until.toISOString()}>{day(review.until)}</time>
						<p>{review.summary}</p>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="note">No reviews yet. The first comes a day after your first votes.</p>
		{/if}
	</section>

	<section aria-labelledby="log">
		<h2 id="log">Changes</h2>
		{#if change.message}<p role="alert" class="error">{change.message}</p>{/if}
		{#if data.changes.length}
			<ul class="changes">
				{#each data.changes as change (change.id)}
					<li class={change.status}>
						<span class="text">{change.text}</span>
						<span class="note"
							>{STATUS[change.status]}
							{day(change.decidedAt ?? change.createdAt)} · {votes(change.votes)}</span
						>
						{#if change.status === 'applied'}
							<form onsubmit={decide} class="buttons">
								<input type="hidden" name="id" value={change.id} />
								<Button size="sm" variant="ghost" name="action" value="undo">Undo</Button>
							</form>
						{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="note">No changes yet.</p>
		{/if}
	</section>
</main>

<style>
	main {
		display: grid;
		gap: var(--space-5);
	}

	h2 {
		margin-bottom: var(--space-3);
	}

	.note {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.error {
		color: var(--ember);
	}

	.overall {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--space-3);
		margin-bottom: var(--space-4);
	}

	.overall strong {
		font-size: var(--text-xl);
		font-variant-numeric: tabular-nums;
	}

	/* One column per week, the newest last. */
	.weeks {
		display: grid;
		grid-template-columns: repeat(8, minmax(0, 1fr));
		gap: var(--space-2);
		margin: 0 0 var(--space-3);
		padding: 0;
		list-style: none;
	}

	.weeks li {
		display: grid;
		justify-items: center;
		gap: var(--space-1);
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
		color: var(--ink-3);
	}

	.column {
		position: relative;
		display: block;
		width: 100%;
		max-width: 2.5rem;
		height: 5rem;
		background: var(--night-3);
		border-radius: var(--radius-s);
		overflow: hidden;
	}

	.fill {
		position: absolute;
		inset: auto 0 0;
		background: var(--firefly-line);
	}

	.rate {
		color: var(--ink-2);
	}

	.section-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
	}

	.changes,
	.reviews {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.changes li {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 2px var(--space-3);
		padding-bottom: var(--space-3);
		border-bottom: 1px solid var(--line);
	}

	.changes .text {
		font-weight: var(--weight-medium);
		font-variant-numeric: tabular-nums;
	}

	.changes .note {
		grid-column: 1;
	}

	.buttons {
		grid-column: 2;
		grid-row: 1 / span 2;
		display: flex;
		gap: var(--space-2);
	}

	.undone .text,
	.dismissed .text {
		color: var(--ink-3);
		text-decoration: line-through;
	}

	.reviews li {
		display: grid;
		gap: var(--space-1);
	}

	.reviews time {
		font-size: var(--text-sm);
		color: var(--ink-3);
	}
</style>
