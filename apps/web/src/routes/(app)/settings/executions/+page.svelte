<script lang="ts">
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import { resolve } from '$app/paths';
	import { HotaruApiError } from '@hotaru/sdk';
	import { RotateCcw } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import { usd } from '#lib/money.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { FormProblem, Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** Stage switches save through /api/v1/pipeline/stages: every stage, on or off. */
	const stagesForm = new Submission();
	async function saveStages(fields: FormData) {
		await api.setPipelineStages(
			Object.fromEntries(data.stages.map((stage) => [stage.name, fields.get(stage.name) === 'on']))
		);
		return true as const;
	}

	/** "Run again" for one item, through /api/v1/items/:id/pipeline. */
	const rerun = new Submission<string>();
	async function rerunItem(fields: FormData) {
		const itemId = String(fields.get('itemId') ?? '');
		try {
			await api.rerunPipeline(itemId);
		} catch (e) {
			// The page's own words for what the API reports.
			if (e instanceof HotaruApiError && e.status === 404)
				throw new FormProblem('That item is gone.');
			if (e instanceof HotaruApiError && e.status === 409)
				throw new FormProblem('That item is already queued or running.');
			throw e;
		}
		return itemId;
	}

	/** Every skipped or failed item at once, through /api/v1/pipeline/rerun. */
	const rerunAll = new Submission<number>();
	async function rerunAllItems() {
		const { queued } = await api.rerunPipelineAll();
		return queued;
	}
	const requeueable = $derived(data.counts.failed + data.counts.skipped);
	const message = $derived(stagesForm.message || rerun.message || rerunAll.message);

	/** Extraction failures shown before "Show all": the sources that fail most. */
	const FAILURES_SHOWN = 10;
	let allFailures = $state(false);
	const failures = $derived(
		allFailures ? data.extractionFailures : data.extractionFailures.slice(0, FAILURES_SHOWN)
	);

	const dates = dateSettings();
	const date = (d: Date | null) => (d ? shortDate(d, dates()) : '—');
	const clock = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

	const FILTERS = [
		{ value: undefined, label: 'All' },
		{ value: 'running', label: 'Running' },
		{ value: 'queued', label: 'Queued' },
		{ value: 'done', label: 'Done' },
		{ value: 'skipped', label: 'Skipped' },
		{ value: 'failed', label: 'Failed' }
	] as const;

	const STATUS_LABELS: Record<string, string> = {
		queued: 'Queued',
		running: 'Running',
		done: 'Done',
		skipped: 'Skipped',
		failed: 'Failed'
	};

	const REASONS: Record<string, string> = {
		disabled: 'turned off',
		budget: 'over budget',
		not_applicable: 'not needed',
		upstream_failed: 'an earlier stage failed',
		no_key: 'no OpenRouter key'
	};

	const total = $derived(Object.values(data.counts).reduce((sum, n) => sum + n, 0));
	const label = (stage: string) => data.stages.find((s) => s.name === stage)?.label ?? stage;

	function filterHref(status: string | undefined, before?: string) {
		// A local helper for the link, not reactive state.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const params = new URLSearchParams();
		if (status) params.set('status', status);
		if (before) params.set('before', before);
		const query = params.size ? `?${params}` : '';
		return `${resolve('/(app)/settings/executions')}${query}`;
	}

	const nextHref = $derived(data.nextBefore ? filterHref(data.status, data.nextBefore) : null);

	/** Stage settings save as soon as they change. */
	const submit = (event: Event) => (event.currentTarget as HTMLInputElement).form?.requestSubmit();
</script>

<svelte:head>
	<title>Executions · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Executions</h1>
		<p class="lede">
			Every new item goes through the AI pipeline: one stage after another, each one checkpointed,
			so a restart picks up where it stopped and never pays for a call twice.
		</p>
	</header>

	{#if aiOff()}<AiOff lead="Paid stages are skipped for you." />{/if}

	{#if message}<p role="alert">{message}</p>{/if}
	{#if rerun.saved}<p role="status">Queued again. It runs within a few seconds.</p>{/if}
	{#if data.budget.reached}
		<p role="status" class="note">
			Your monthly AI budget is reached, so paid stages are skipped until {data.budget.resetDay}.
			<a href={resolve('/(app)/settings/costs')}>Costs</a>
		</p>
	{/if}
	{#if !data.running}
		<p role="status" class="note">The pipeline is turned off on this server (PIPELINE_ENABLED).</p>
	{/if}

	<Card>
		<h2>Stages</h2>
		{#if data.stages.length}
			<form class="stages" onsubmit={stagesForm.handle(saveStages)}>
				{#each data.stages as stage (stage.name)}
					<Toggle
						name={stage.name}
						checked={stage.enabled}
						onchange={submit}
						label={stage.label}
						hint={[
							stage.scope === 'item' ? 'Once per item' : 'For each of your items',
							stage.paid ? 'paid, counts against your AI budget' : 'free'
						].join(' · ')}
					/>
				{/each}
			</form>
		{:else}
			<p class="note">
				No stages yet. Extraction, the relevance gate, deduplication, summaries and scores each add
				one. Until then, nothing is queued.
			</p>
		{/if}
	</Card>

	{#if data.extractionFailures.length}
		<h2>Extraction failures</h2>
		<p class="note">
			Sources whose pages or transcripts couldn’t be loaded in the last 30 days. Their items keep
			the feed’s text, or a video’s description.
		</p>
		<div class="table-scroll">
			<table>
				<thead>
					<tr>
						<th scope="col">Source</th>
						<th scope="col" class="num">Failed</th>
						<th scope="col">Last reason</th>
					</tr>
				</thead>
				<tbody>
					{#each failures as source (source.sourceId)}
						<tr>
							<td>{source.title}</td>
							<td class="num">{source.failed} of {source.items}</td>
							<td class="reason">{source.lastError ?? '—'}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if data.extractionFailures.length > FAILURES_SHOWN}
			<div class="more">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					aria-expanded={allFailures}
					onclick={() => (allFailures = !allFailures)}
				>
					{allFailures ? 'Show fewer' : `Show all ${data.extractionFailures.length}`}
				</Button>
			</div>
		{/if}
	{/if}

	<!-- eslint-disable svelte/no-navigation-without-resolve -- resolved in filterHref -->
	<nav class="filters" aria-label="Filter by status">
		{#each FILTERS as filter (filter.label)}
			<a
				href={filterHref(filter.value)}
				aria-current={data.status === filter.value ? 'page' : undefined}
			>
				{filter.label}
				<span class="count">{filter.value ? data.counts[filter.value] : total}</span>
			</a>
		{/each}
	</nav>

	{#if rerunAll.result !== null}
		<p role="status" class="note">
			{rerunAll.result}
			{rerunAll.result === 1 ? 'item' : 'items'} queued again.
			{rerunAll.result === 1 ? 'It runs' : 'They run'} within a few seconds.
		</p>
	{/if}
	{#if requeueable > 0}
		<div class="requeue">
			<form onsubmit={rerunAll.handle(() => rerunAllItems())}>
				<Button
					variant="ghost"
					size="sm"
					title={data.estimate.perItemUsd > 0
						? `About ${usd(data.estimate.perItemUsd * requeueable)} for all of them`
						: undefined}
				>
					{#snippet icon()}<RotateCcw />{/snippet}
					Re-enqueue {requeueable} skipped or failed
				</Button>
			</form>
		</div>
	{/if}

	{#if data.executions.length}
		{#if data.estimate.perItemUsd > 0}
			<p class="note">
				Running an item again costs about {usd(data.estimate.perItemUsd)}, from the last 30 days.
			</p>
		{/if}
		<div class="table-scroll">
			<table>
				<thead>
					<tr>
						<th scope="col">Item</th>
						<th scope="col">Status</th>
						<th scope="col">Stages</th>
						<th scope="col">Updated</th>
						<th scope="col"><span class="visually-hidden">Actions</span></th>
					</tr>
				</thead>
				<tbody>
					{#each data.executions as execution (execution.itemId)}
						<tr>
							<td class="item">
								<a href={resolve('/(app)/items/[id]', { id: execution.itemId })}>
									{execution.title ?? execution.url ?? 'Untitled'}
								</a>
								{#if execution.error}<span class="error">{execution.error}</span>{/if}
								{#if execution.runs > 1}<span class="note">Run {execution.runs}</span>{/if}
								{#if execution.retryAt}
									<span class="note">Tries again by itself at {clock(execution.retryAt)}</span>
								{:else if execution.status === 'failed' && execution.retries}
									<span class="note"
										>Tried again {execution.retries}
										{execution.retries === 1 ? 'time' : 'times'} by itself</span
									>
								{/if}
							</td>
							<td
								><span class="status {execution.status}">{STATUS_LABELS[execution.status]}</span
								></td
							>
							<td>
								{#if execution.steps.length}
									<ul class="steps">
										{#each execution.steps as step (step.stage)}
											<li class={step.status} title={step.error ?? step.note ?? undefined}>
												{label(step.stage)}:
												{step.status === 'skipped' && step.reason
													? `skipped, ${REASONS[step.reason]}`
													: step.status}
												{#if step.note && step.status === 'done'}<span class="note"
														>· {step.note}</span
													>{/if}
											</li>
										{/each}
									</ul>
								{:else}
									<span class="note">—</span>
								{/if}
							</td>
							<td class="when">{date(execution.updatedAt)}</td>
							<td>
								{#if execution.status !== 'queued' && execution.status !== 'running'}
									<form onsubmit={rerun.handle(rerunItem)}>
										<input type="hidden" name="itemId" value={execution.itemId} />
										<Button
											variant="ghost"
											size="sm"
											aria-label="Run again: {execution.title ?? 'item'}"
											title={data.estimate.perItemUsd > 0
												? `About ${usd(data.estimate.perItemUsd)}`
												: undefined}
										>
											{#snippet icon()}<RotateCcw />{/snippet}
											Run again
										</Button>
									</form>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if nextHref}<p><a href={nextHref}>Older</a></p>{/if}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{:else}
		<p class="note">
			{data.status
				? `No ${STATUS_LABELS[data.status]?.toLowerCase()} items.`
				: 'Nothing has gone through the pipeline yet.'}
		</p>
	{/if}
</main>

<style>
	.note {
		color: var(--ink-3);
	}

	.more {
		margin-top: var(--space-2);
	}

	.stages {
		display: grid;
		gap: var(--space-3);
	}

	.filters {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin: var(--space-5) 0 var(--space-3);
	}

	.filters a {
		display: inline-flex;
		gap: var(--space-2);
		align-items: center;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-s);
		color: var(--ink-2);
		font-size: var(--text-sm);
		text-decoration: none;
	}

	.filters a[aria-current='page'] {
		background: var(--night-3);
		color: var(--ink);
	}

	.count {
		color: var(--ink-3);
		font-variant-numeric: tabular-nums;
	}

	.requeue {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
		margin-bottom: var(--space-3);
	}

	.item {
		display: grid;
		gap: var(--space-1);
		min-width: 14rem;
	}

	.error {
		color: var(--ember);
		font-size: var(--text-sm);
	}

	.status {
		white-space: nowrap;
		color: var(--ink-2);
	}

	.status.running,
	.status.queued {
		color: var(--lantern);
	}

	.status.failed {
		color: var(--ember);
	}

	.steps {
		display: grid;
		gap: var(--space-1);
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.steps .failed {
		color: var(--ember);
	}

	.steps .skipped {
		color: var(--ink-3);
	}

	.num {
		text-align: right;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	.reason {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.when {
		white-space: nowrap;
		color: var(--ink-3);
	}
</style>
