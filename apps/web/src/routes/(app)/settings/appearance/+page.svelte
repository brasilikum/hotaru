<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ReadingPreferencesRequest } from '@hotaru/sdk';
	import Card from '#lib/components/ui/Card.svelte';
	import Slider from '#lib/components/ui/Slider.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { DATE_FORMAT_OPTIONS, dateTime } from '#lib/dates.ts';
	import { preferences, TEXT_SCALE, type Theme } from '#lib/preferences.svelte.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// Each form says "Saved." for itself. All three save through /api/v1/me/preferences.
	const reading = new Submission();
	const datesForm = new Submission();
	const youtube = new Submission();
	const savePreferences = async (patch: ReadingPreferencesRequest) => {
		await api.updatePreferences(patch);
		return true as const;
	};
	const dates = dateSettings();

	// The example is the same moment everywhere: 31 December 2026, 21:30, shown in UTC so the
	// server and the browser write the same text.
	const SAMPLE = Date.UTC(2026, 11, 31, 21, 30);
	const example = (format: (typeof DATE_FORMAT_OPTIONS)[number]['value']) =>
		dateTime(new Date(SAMPLE), { format, locale: dates().locale, timeZone: 'UTC' });

	const themeOptions: { value: Theme; label: string; hint: string }[] = [
		{ value: 'system', label: 'System', hint: 'Day or night, as this device is set.' },
		{ value: 'day', label: 'Day', hint: 'A summer sky, white cards and dark text.' },
		{ value: 'night', label: 'Night', hint: 'Dusk and fireflies, for dim rooms.' }
	];

	const markReadOptions = [
		{
			value: 'open',
			label: 'When I open it',
			hint: 'In the reader or on the original site. Scrolling past leaves it unread.'
		},
		{
			value: 'scroll',
			label: 'When I scroll past it',
			hint: 'Fast triage: whatever leaves the top of the screen counts as read.'
		}
	] as const;
</script>

<svelte:head>
	<title>Appearance · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Appearance</h1>
		<p class="lede">
			These settings belong to this device, so the iPad and the desktop can differ.
		</p>
	</header>

	<Card class="settings">
		<fieldset>
			<legend>Theme</legend>
			{#each themeOptions as option (option.value)}
				<label class="choice">
					<input type="radio" name="theme" value={option.value} bind:group={preferences.theme} />
					<span class="text">
						<span class="label">{option.label}</span>
						<span class="hint">{option.hint}</span>
					</span>
				</label>
			{/each}
		</fieldset>
		<hr />
		<Slider
			label="Text size"
			min={TEXT_SCALE.min}
			max={TEXT_SCALE.max}
			step={TEXT_SCALE.step}
			bind:value={preferences.textScale}
			format={(v) => `${Math.round(v * 100)}%`}
		/>
		<p class="sample">
			Fireflies flash to find each other in the dark. Each species has its own rhythm, and the light
			is cold: almost all of the energy becomes light, very little becomes heat.
		</p>
		<hr />
		<Toggle
			bind:checked={preferences.fireflies}
			label="Moving fireflies and butterflies"
			hint="Off, the fireflies at night and the butterflies by day stand still in the top band. Reduced motion on this device always stops them."
		/>
	</Card>

	<section class="group" aria-labelledby="reading">
		<div class="page-head">
			<h2 id="reading">Reading</h2>
			<p class="lede">For your account, on every device.</p>
		</div>
		<Card class="settings">
			<form
				onsubmit={reading.handle((fields) =>
					savePreferences({
						markReadOn: fields.get('markReadOn') as ReadingPreferencesRequest['markReadOn']
					})
				)}
			>
				<fieldset>
					<legend>Mark an item as read</legend>
					{#each markReadOptions as option (option.value)}
						<label class="choice">
							<input
								type="radio"
								name="markReadOn"
								value={option.value}
								checked={data.reading.markReadOn === option.value}
								onchange={(event) => event.currentTarget.form?.requestSubmit()}
							/>
							<span class="text">
								<span class="label">{option.label}</span>
								<span class="hint">{option.hint}</span>
							</span>
						</label>
					{/each}
				</fieldset>
				{#if reading.message}<p role="alert">{reading.message}</p>{/if}
				{#if reading.saved}<p class="saved" role="status">Saved.</p>{/if}
			</form>
		</Card>
	</section>

	<section class="group" aria-labelledby="dates">
		<div class="page-head">
			<h2 id="dates">Dates</h2>
			<p class="lede">
				How dates and times are written, on every device. Recent items still say "5 min ago".
			</p>
		</div>
		<Card class="settings">
			<form
				onsubmit={datesForm.handle((fields) =>
					savePreferences({
						dateFormat: fields.get('dateFormat') as ReadingPreferencesRequest['dateFormat']
					})
				)}
			>
				<fieldset>
					<legend>Date format</legend>
					{#each DATE_FORMAT_OPTIONS as option (option.value)}
						<label class="choice">
							<input
								type="radio"
								name="dateFormat"
								value={option.value}
								checked={dates().format === option.value}
								onchange={(event) => event.currentTarget.form?.requestSubmit()}
							/>
							<span class="text">
								<span class="label">{option.label}</span>
								<span class="hint">{option.hint}</span>
								<span class="example">{example(option.value)}</span>
							</span>
						</label>
					{/each}
				</fieldset>
				{#if datesForm.message}<p role="alert">{datesForm.message}</p>{/if}
				{#if datesForm.saved}<p class="saved" role="status">Saved.</p>{/if}
			</form>
		</Card>
	</section>

	<section class="group" aria-labelledby="youtube">
		<div class="page-head">
			<h2 id="youtube">YouTube</h2>
			<p class="lede">
				What the stream leaves out, on every device. Starred videos always stay in Starred.
			</p>
		</div>
		<Card class="settings">
			<form
				onsubmit={youtube.handle((fields) =>
					savePreferences({
						hideShorts: fields.get('hideShorts') === 'on',
						hideLive: fields.get('hideLive') === 'on'
					})
				)}
			>
				<Toggle
					name="hideShorts"
					checked={data.reading.hideShorts}
					label="Hide Shorts"
					hint="Vertical videos under three minutes."
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				/>
				<hr />
				<Toggle
					name="hideLive"
					checked={data.reading.hideLive}
					label="Hide live streams"
					hint="Streams that are running, scheduled, or over. Hotaru knows a video is a stream only when it can look it up."
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				/>
				{#if youtube.message}<p role="alert">{youtube.message}</p>{/if}
				{#if youtube.saved}<p class="saved" role="status">Saved.</p>{/if}
			</form>
		</Card>
	</section>

	<p class="lede">
		<a href={resolve('/(app)/design')}>Design system</a>: every color, type size and component in
		one place.
	</p>
</main>

<style>
	:global(.settings) {
		max-width: 36rem;
	}

	.sample {
		color: var(--ink-2);
		max-width: var(--measure);
	}

	hr {
		margin: var(--space-1) 0;
	}

	.group {
		display: grid;
		gap: var(--space-4);
	}

	fieldset {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		border: 0;
	}

	legend {
		margin-bottom: var(--space-2);
		font-weight: var(--weight-medium);
	}

	.choice {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		cursor: pointer;
		transition:
			border-color var(--duration-fast) var(--ease-out),
			background-color var(--duration-fast) var(--ease-out);
	}

	.choice:hover {
		background: var(--night-3);
	}

	.choice:has(input:checked) {
		border-color: color-mix(in srgb, var(--firefly-line) 45%, transparent);
	}

	.choice input {
		width: 18px;
		height: 18px;
		margin: 3px 0 0;
		flex: none;
	}

	.text {
		display: grid;
		gap: 2px;
	}

	.label {
		font-size: var(--text-base);
		color: var(--ink);
	}

	.hint {
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
		color: var(--ink-2);
	}

	.example {
		font-size: var(--text-sm);
		color: var(--ink);
		font-variant-numeric: tabular-nums;
	}

	.saved {
		margin-top: var(--space-2);
		font-size: var(--text-sm);
		color: var(--ink-2);
	}
</style>
