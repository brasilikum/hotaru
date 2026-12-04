<script lang="ts">
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import { resolve } from '$app/paths';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { FormProblem, Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** Saved through /api/v1/gate. The threshold is typed in percent, the API takes 0–1. */
	const save = new Submission();
	const problem = (message: string) => new FormProblem(message);
	async function saveGate(fields: FormData) {
		const interests = String(fields.get('interests') ?? '');
		const raw = String(fields.get('threshold') ?? '').replace(',', '.');
		const percent = Number(raw);
		const { minPercent: min, maxPercent: max } = data;
		if (raw.trim() === '' || !Number.isFinite(percent) || percent < min || percent > max)
			throw problem(`Enter a threshold from ${min} to ${max} %.`);
		if (interests.length > data.maxInterestsText)
			throw problem(`Keep the interests under ${data.maxInterestsText} characters.`);
		await api.setGateSettings({ interests, threshold: percent / 100 });
		typed = undefined;
		return true as const;
	}

	const gate = $derived(data.gate);
	const percent = (value: number) => Math.round(value * 100);
	const filteredHref = `${resolve('/(app)')}?show=filtered`;

	/** What's in the field while you type; undefined once saved, so the sorted text shows. */
	let typed = $state<string | undefined>();
	/** Counts interests as core's parseInterests does: by line or comma, without duplicates. */
	const countInterests = (text: string) =>
		new Set(
			text
				.split(/[\n,]/)
				.map((part) => part.replace(/\s+/g, ' ').trim().toLowerCase())
				.filter(Boolean)
		).size;
	const count = $derived(countInterests(typed ?? gate.interests));
</script>

<svelte:head>
	<title>Gate · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Gate</h1>
		<p class="lede">
			The AI gate leaves items out of your stream that aren’t worth your attention: teasers, ads,
			bare links, posts off your topics. Nothing is deleted. Filtered items stay in search and under
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above, plus a query -->
			<a href={filteredHref}>Filtered</a>, each with the reason.
		</p>
	</header>

	{#if aiOff()}<AiOff lead="The AI gate is off." />{/if}

	<form class="settings" onsubmit={save.handle(saveGate)}>
		<Card>
			<h2>Your interests</h2>
			<label>
				One per line
				<textarea
					name="interests"
					rows="8"
					maxlength={data.maxInterestsText}
					placeholder={gate.readerInterests.join('\n') || 'Svelte\nJapan\nTypography'}
					aria-describedby={count ? 'interest-count' : undefined}
					oninput={(event) => (typed = event.currentTarget.value)}>{gate.interests}</textarea
				>
			</label>
			{#if count}
				<p id="interest-count" class="note" class:error={count > data.maxInterests}>
					{count} of {data.maxInterests} interests.
					{#if count > data.maxInterests}
						The gate uses only the first {data.maxInterests}, in alphabetical order.
					{/if}
				</p>
			{/if}
			<p class="note">
				{#if gate.interests.trim()}
					The gate judges each new item against these, up to {data.maxInterests}. Saving sorts them
					alphabetically.
				{:else if gate.readerInterests.length}
					Empty: the gate uses your tags’ names: {gate.readerInterests.join(', ')}.
				{:else}
					Empty, and you have no tags: the gate judges only whether an item has substance.
				{/if}
				New interests apply to new items. Run an item again under
				<a href={resolve('/(app)/settings/executions')}>Executions</a> to judge it again.
			</p>
		</Card>

		<Card>
			<h2>Threshold</h2>
			<label class="threshold">
				Filter out items below this worth, in %
				<input
					name="threshold"
					type="number"
					inputmode="numeric"
					min={data.minPercent}
					max={data.maxPercent}
					step="1"
					required
					value={percent(gate.threshold)}
					aria-invalid={save.message ? 'true' : undefined}
				/>
			</label>
			<p class="note">
				jev says how likely an item is worth your attention. Lower lets more through, higher filters
				more. The default, {percent(gate.defaultThreshold)} %, lost 2 of 78 good items in a test on real
				feeds. A new threshold applies at once, also to items already judged.
			</p>
		</Card>

		<div class="actions">
			<Button variant="primary" disabled={save.pending}>Save</Button>
			{#if save.message}<p role="alert" class="error">{save.message}</p>{/if}
			{#if save.saved}<p role="status" class="note">Saved.</p>{/if}
		</div>
	</form>

	<p class="note">
		{gate.filteredCount === 1
			? '1 item is filtered out of your stream.'
			: `${gate.filteredCount.toLocaleString('en-US')} items are filtered out of your stream.`}
		Sources marked <strong>Always show</strong> on the
		<a href={resolve('/(app)/sources')}>Sources</a> page skip the gate, such as favorite podcasts
		whose feed text is only a teaser. The gate is a paid stage, about $0.06 per 1,000 items: it’s
		skipped while you’re over your <a href={resolve('/(app)/settings/costs')}>monthly budget</a>,
		and those items stay in the stream.
	</p>
</main>

<style>
	.settings {
		display: grid;
		gap: var(--space-4);
	}

	.note {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.error {
		color: var(--ember);
	}

	label {
		display: grid;
		gap: var(--space-2);
		max-width: 36rem;
	}

	.threshold input {
		max-width: 8rem;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-4);
		align-items: center;
	}

	h2 {
		margin-bottom: var(--space-3);
	}
</style>
