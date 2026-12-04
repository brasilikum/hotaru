<script lang="ts">
	import { resolve } from '$app/paths';
	import type { RankingSettingsRequest } from '@hotaru/sdk';
	import { untrack } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Slider from '#lib/components/ui/Slider.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { FormProblem, Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// The form's own copy: the sliders move it, Save sends it, Reset brings back the defaults.
	let values = $state(untrack(() => ({ ...data.ranking })));

	const factors = [
		{
			key: 'keywords',
			label: 'Keywords',
			hint: 'Your keywords’ weights. +100 on a keyword is one point, −100 minus one; together at most ±2.'
		},
		{
			key: 'source',
			label: 'Source weight',
			hint: 'Much more is one point, More half a point, Less minus one, Much less minus two.'
		},
		{
			key: 'signal',
			label: 'Signal',
			hint: 'Signal 100 is one point, 50 nothing, 0 minus one.'
		},
		{ key: 'facts', label: 'Facts', hint: 'The same for Facts.' },
		{
			key: 'hype',
			label: 'Hype',
			hint: 'The other way round: Hype 0 is one point, 100 minus one.'
		},
		{
			key: 'story',
			label: 'Story size',
			hint: 'How many of your sources carry the same story: two sources are one point, four or more two.'
		}
	] as const;

	const factorText = (value: number) => (value === 0 ? 'Off' : `× ${value}`);

	const halfLifeText = (hours: number) =>
		hours < 24
			? `${hours} hours`
			: hours === 24
				? '1 day'
				: hours === 168
					? '1 week'
					: `${hours / 24} days`;

	const forYouHref = `${resolve('/(app)')}?sort=foryou`;

	/** Saved through /api/v1/ranking, every factor and the half-life together. */
	const save = new Submission();
	const problem = (message: string) => new FormProblem(message);
	async function saveRanking(fields: FormData) {
		const patch: RankingSettingsRequest = {};
		for (const { key } of factors) {
			const value = Number(fields.get(key));
			if (!Number.isFinite(value) || value < 0 || value > 3)
				throw problem('A factor goes from 0 to 3.');
			patch[key] = Math.round(value * 100) / 100;
		}
		const halfLife = Number(fields.get('halfLifeHours'));
		if (!Number.isInteger(halfLife) || halfLife < 1 || halfLife > 720)
			throw problem('Choose how fast items age.');
		patch.halfLifeHours = halfLife;
		await api.setRankingSettings(patch);
		return true as const;
	}
</script>

<svelte:head>
	<title>Ranking · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Ranking</h1>
		<p class="lede">
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above, plus a query -->
			<a href={forYouHref}>For you</a> orders your stream by what you care about: your keywords, your
			sources, the scores, and how fresh an item is. Each part gives points; one point doubles an item’s
			standing. “Why?” on a card shows its points. Newest first stays as it is.
		</p>
	</header>

	<form class="settings" onsubmit={save.handle(saveRanking)}>
		<Card class="parts">
			<h2>How much each part counts</h2>
			{#each factors as factor (factor.key)}
				<div class="factor">
					<Slider
						name={factor.key}
						label={factor.label}
						min={0}
						max={3}
						step={0.25}
						bind:value={values[factor.key]}
						format={factorText}
					/>
					<p class="note">{factor.hint}</p>
				</div>
			{/each}
		</Card>

		<Card>
			<h2>Freshness</h2>
			<label class="half-life">
				An item loses one point every
				<select name="halfLifeHours" bind:value={values.halfLifeHours}>
					{#each data.halfLives as hours (hours)}
						<option value={hours}>{halfLifeText(hours)}</option>
					{/each}
					{#if !data.halfLives.includes(values.halfLifeHours)}
						<option value={values.halfLifeHours}>{halfLifeText(values.halfLifeHours)}</option>
					{/if}
				</select>
			</label>
			<p class="note">
				Shorter keeps For you close to the news; longer lets a good item from last week rise above a
				so-so one from this morning.
			</p>
		</Card>

		<div class="actions">
			<Button variant="primary" disabled={save.pending}>Save</Button>
			<Button type="button" variant="ghost" onclick={() => (values = { ...data.defaults })}
				>Reset to defaults</Button
			>
			{#if save.message}<p role="alert" class="error">{save.message}</p>{/if}
			{#if save.saved}<p role="status" class="note">Saved. For you ranks with it now.</p>{/if}
		</div>
	</form>

	<p class="note">
		Weigh keywords under <a href={resolve('/(app)/settings/keywords')}>Keywords</a> and sources on
		the
		<a href={resolve('/(app)/sources')}>Sources</a> page. Nothing is stored from the ranking, so every
		change counts at once.
	</p>
</main>

<style>
	.settings {
		display: grid;
		gap: var(--space-4);
	}

	:global(.parts) {
		display: grid;
		gap: var(--space-4);
	}

	.factor {
		display: grid;
		gap: var(--space-1);
		max-width: 36rem;
	}

	.note {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.error {
		color: var(--ember);
	}

	.half-life {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		align-items: center;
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
