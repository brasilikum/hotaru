<script lang="ts">
	import { resolve } from '$app/paths';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import { usd } from '#lib/money.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { FormProblem, Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** The old form's own checks, so a wrong amount gets a message about dollars. */
	const budget = new Submission();
	const problem = (message: string) => new FormProblem(message);
	async function saveBudget(fields: FormData) {
		const raw = String(fields.get('budgetUsd') ?? '').replace(',', '.');
		const budgetUsd = Number(raw);
		if (raw.trim() === '' || !Number.isFinite(budgetUsd) || budgetUsd < 0)
			throw problem('Enter a budget in dollars, such as 10.');
		if (budgetUsd > data.maxBudget) throw problem(`The budget can be at most $${data.maxBudget}.`);
		await api.setAiBudget(budgetUsd);
		return true as const;
	}

	// Your own OpenRouter key (SI-564). The field is emptied after saving: the key never comes back.
	const ownKey = new Submission();
	const saveKey = ownKey.handle(async (fields, form) => {
		const key = String(fields.get('key') ?? '').trim();
		if (!key) throw problem('Paste your OpenRouter API key.');
		await api.setModelKey(key);
		form.reset();
		return true as const;
	});
	const removeKey = () =>
		ownKey.run(async () => {
			await api.deleteModelKey();
			return true as const;
		});

	// Only admins may use this instance's key (SI-578): anyone else needs a key of their own.
	const admin = $derived(data.user.role === 'admin');
	const costs = $derived(data.costs);
	const label = (stage: string) => data.stageLabels[stage] ?? stage;
	const perItem = (stage: string) => costs.perItem.find((s) => s.stage === stage)?.perItemUsd;
	const count = (n: number) => n.toLocaleString('en-US');
</script>

<svelte:head>
	<title>Costs · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Costs</h1>
		<p class="lede">
			Every model and jev call the AI pipeline makes for you, with the cost OpenRouter charged for
			it. Once this month’s spend reaches your budget, paid stages are skipped until the month ends.
			Reading works as usual.
		</p>
	</header>

	{#if data.modelKey.error}
		<!-- Your own OpenRouter key was refused or can't be read (SI-576). -->
		<p role="alert" class="reached">
			Your own OpenRouter key doesn’t work: your AI calls fail until you
			<a href="#own-key">replace or remove it</a>.
		</p>
	{/if}

	{#if !admin && !data.modelKey.set}
		<!-- Without a key of their own, a non-admin's AI features are off (SI-578). -->
		<p role="status" class="reached">
			AI features are off for you: only admins may use this instance’s OpenRouter key.
			<a href="#own-key">Add your own key</a> to turn them on.
		</p>
	{/if}

	{#if costs.reached}
		<p role="status" class="reached">
			Budget reached. Paid stages are skipped until {data.dates.resetDay}.
		</p>
	{/if}

	<Card>
		<h2>{data.dates.month}</h2>
		<div class="month">
			<p class="spent">
				<span class="amount">{usd(costs.spentUsd)}</span>
				<span class="of">of {usd(costs.budgetUsd)}</span>
			</p>
			<meter
				min="0"
				max={costs.budgetUsd || 1}
				low={costs.budgetUsd * 0.75}
				high={costs.budgetUsd * 0.9}
				optimum="0"
				value={costs.budgetUsd ? costs.spentUsd : 1}
				aria-label="Spent of this month’s budget"
			></meter>
			<dl class="figures">
				<div>
					<dt>Today</dt>
					<dd>{usd(costs.todayUsd)}</dd>
				</div>
				<div>
					<dt>Forecast for {data.dates.month}</dt>
					<dd class:over={costs.forecastUsd > costs.budgetUsd}>{usd(costs.forecastUsd)}</dd>
				</div>
				<div>
					<dt>Left</dt>
					<dd>{usd(costs.remainingUsd)}</dd>
				</div>
			</dl>
			<p class="note">
				Months start on the 1st in {costs.timeZone}. The forecast adds the last seven days’ average
				for each day that is left.
			</p>
		</div>
	</Card>

	<Card>
		<h2>Monthly budget</h2>
		<form class="budget" onsubmit={budget.handle(saveBudget)}>
			<label>
				US dollars per month
				<input
					name="budgetUsd"
					type="number"
					inputmode="decimal"
					min="0"
					max={data.maxBudget}
					step="0.01"
					required
					value={costs.budgetUsd}
					aria-invalid={budget.message ? 'true' : undefined}
				/>
			</label>
			<Button variant="primary" disabled={budget.pending}>Save</Button>
		</form>
		{#if budget.message}<p role="alert" class="error">{budget.message}</p>{/if}
		{#if budget.saved}<p role="status" class="note">Saved.</p>{/if}
		<p class="note">
			0 turns paid stages off. The OpenRouter key’s own limit stays as a backstop for the whole
			instance.
		</p>
	</Card>

	<Card>
		<h2 id="own-key">Your own OpenRouter key</h2>
		{#if data.modelKey.set}
			<p>
				Your AI calls go out with your own key, ending in <code>…{data.modelKey.hint}</code>, and
				OpenRouter bills you. Your budget above still stops paid stages; the instance’s limit
				doesn’t apply.
			</p>
			{#if data.modelKey.error}
				<div class="key-problem">
					<p class="error">{data.modelKey.error}</p>
					<p>
						Until then, your paid stages and the chat fail: they never fall back to this instance’s
						key. {admin
							? 'Paste a key that works below, or remove yours to use this instance’s key again, within your budget.'
							: 'Paste a key that works below. Without a key, your AI features are off.'}
					</p>
				</div>
			{/if}
		{:else}
			<p class="note">
				{admin
					? 'Without one, your calls use this instance’s key, within your budget.'
					: 'Only admins may use this instance’s key: without one of your own, your AI features are off.'}
				With one, OpenRouter bills you directly. Make a key at
				<a href="https://openrouter.ai/settings/keys" rel="noreferrer" target="_blank"
					>openrouter.ai/settings/keys</a
				>. It’s checked with OpenRouter, stored encrypted, and never shown again.
			</p>
		{/if}
		<form class="budget" onsubmit={saveKey}>
			<label>
				{data.modelKey.set ? 'Replace with another key' : 'OpenRouter API key'}
				<input
					name="key"
					type="password"
					autocomplete="off"
					spellcheck="false"
					placeholder="sk-or-v1-…"
					required
				/>
			</label>
			<Button variant="primary" disabled={ownKey.pending}>Save key</Button>
			{#if data.modelKey.set}
				<Button variant="ghost" type="button" disabled={ownKey.pending} onclick={removeKey}
					>Remove key</Button
				>
			{/if}
		</form>
		{#if ownKey.message}<p role="alert" class="error">{ownKey.message}</p>{/if}
		{#if ownKey.saved}<p role="status" class="note">Saved.</p>{/if}
	</Card>

	{#if costs.byStage.length}
		<h2>By stage</h2>
		<div class="table-scroll">
			<table>
				<thead>
					<tr>
						<th scope="col">Stage</th>
						<th scope="col" class="num">Items</th>
						<th scope="col" class="num">Calls</th>
						<th scope="col" class="num">Tokens in / out</th>
						<th scope="col" class="num">Cost</th>
						<th scope="col" class="num">Per item, 30 days</th>
					</tr>
				</thead>
				<tbody>
					{#each costs.byStage as stage (stage.stage)}
						{@const each = perItem(stage.stage)}
						<tr>
							<td class="name">{label(stage.stage)}</td>
							<td class="num">{count(stage.items)}</td>
							<td class="num">{count(stage.calls)}</td>
							<td class="num">{count(stage.tokensIn)} / {count(stage.tokensOut)}</td>
							<td class="num">{usd(stage.costUsd)}</td>
							<td class="num">{each === undefined ? '—' : usd(each)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>

		{#if data.checkCosts.length}
			<!-- Your own checks (SI-567) ride in the gate's call, so the ledger has no row of their own. -->
			<h2>Your checks</h2>
			<p class="note">
				Part of the Gate’s cost: each check adds its question to the call that judges every item.
				Estimated from its tokens and your last 30 days. <a href={resolve('/(app)/settings/checks')}
					>Checks</a
				>
			</p>
			<div class="table-scroll">
				<table>
					<thead>
						<tr>
							<th scope="col">Check</th>
							<th scope="col" class="num">Tokens per item</th>
							<th scope="col" class="num">Per month, about</th>
						</tr>
					</thead>
					<tbody>
						{#each data.checkCosts as check (check.checkId)}
							<tr>
								<td class="name">{check.name}</td>
								<td class="num">{count(check.tokensPerItem)}</td>
								<td class="num">{usd(check.usdPerMonth)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}

		<h2>By model</h2>
		<div class="table-scroll">
			<table>
				<thead>
					<tr>
						<th scope="col">Model</th>
						<th scope="col" class="num">Calls</th>
						<th scope="col" class="num">Tokens in / out</th>
						<th scope="col" class="num">Cost</th>
					</tr>
				</thead>
				<tbody>
					{#each costs.byModel as model (`${model.kind}:${model.model}`)}
						<tr>
							<td class="name"><code>{model.model}</code></td>
							<td class="num">{count(model.calls)}</td>
							<td class="num">{count(model.tokensIn)} / {count(model.tokensOut)}</td>
							<td class="num">{usd(model.costUsd)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{:else}
		<p class="note">
			No paid calls this month. Stages that call models are listed in
			<a href={resolve('/(app)/settings/executions')}>Executions</a>.
		</p>
	{/if}
</main>

<style>
	.note {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.error {
		color: var(--ember);
	}

	.key-problem {
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-m);
		background: var(--ember-soft);
	}

	.key-problem p {
		margin: 0;
	}

	.key-problem p + p {
		margin-top: var(--space-2);
		color: var(--ink-2);
	}

	.reached {
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--ember);
		border-radius: var(--radius-m);
		color: var(--ink);
	}

	.month {
		display: grid;
		gap: var(--space-3);
	}

	.spent {
		display: flex;
		align-items: baseline;
		gap: var(--space-2);
		margin: 0;
	}

	.amount {
		font-size: var(--text-2xl);
		font-weight: var(--weight-medium);
		font-variant-numeric: tabular-nums;
	}

	.of {
		color: var(--ink-3);
	}

	meter {
		width: 100%;
		max-width: 36rem;
		height: 0.5rem;
	}

	.figures {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-5);
		margin: 0;
	}

	.figures dt {
		font-size: var(--text-sm);
		color: var(--ink-3);
	}

	.figures dd {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}

	.figures dd.over {
		color: var(--ember);
	}

	.budget {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-4);
		align-items: end;
		max-width: 28rem;
	}

	.budget label {
		flex: 1;
		min-width: 10rem;
	}

	h2 {
		margin-top: var(--space-5);
	}

	td {
		color: var(--ink-2);
	}

	td.name {
		color: var(--ink);
	}

	.num {
		text-align: right;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
</style>
