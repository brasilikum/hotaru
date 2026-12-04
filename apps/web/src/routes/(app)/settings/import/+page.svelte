<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { Download, Upload } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const job = $derived(data.job);

	/** Sends the file to /api/v1/opml, then shows its import job, as ?job= in the address. */
	const upload = new Submission();
	const send = upload.handle(async (fields) => {
		const file = fields.get('file') as File;
		const started = await api.importOpml(await file.text(), {
			keepTags: fields.get('keepTags') === 'on',
			fileName: file.name
		});
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved, plus a query
		await goto(`${resolve('/(app)/settings/import')}?job=${encodeURIComponent(started.id)}`);
		return true;
	});

	function submit(event: SubmitEvent) {
		const file = new FormData(event.currentTarget as HTMLFormElement).get('file');
		if (file instanceof File && file.size) return send(event);
		event.preventDefault();
		upload.message = 'Choose an OPML or CSV file.';
	}

	// While the first fetch runs, reload the job every two seconds.
	$effect(() => {
		if (job?.status !== 'fetching') return;
		const timer = setInterval(() => invalidateAll(), 2000);
		return () => clearInterval(timer);
	});
</script>

<svelte:head>
	<title>Import and export · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Import and export</h1>
		<p class="lede">Bring your subscriptions in from another reader, or take them with you.</p>
	</header>

	<div class="columns">
		<Card>
			<h2>Import subscriptions</h2>
			<p class="note">
				An OPML file from a feed reader. From Inoreader: Preferences → Import/Export → Export as
				OPML.
			</p>
			<p class="note">
				Or your YouTube channels: on
				<a href="https://takeout.google.com" target="_blank" rel="noopener noreferrer"
					>Google Takeout</a
				>, choose only “YouTube and YouTube Music”, then upload
				<code>subscriptions/subscriptions.csv</code> from the download.
			</p>
			<p class="note">
				Feeds you already follow are skipped. New feeds are fetched right after the import.
			</p>
			{#if upload.message}<p role="alert">{upload.message}</p>{/if}
			<form onsubmit={submit}>
				<label>
					OPML or CSV file
					<input
						type="file"
						name="file"
						accept=".opml,.xml,.csv,text/xml,text/x-opml,text/csv"
						required
					/>
				</label>
				<Toggle name="keepTags" checked label="Keep folders as tags" />
				<Button variant="primary" loading={upload.pending}>
					{#snippet icon()}<Upload />{/snippet}
					Import
				</Button>
			</form>
		</Card>

		<Card>
			<h2>Export</h2>
			<p class="note">
				All {data.subscriptions} subscriptions as an OPML file, with tags as folders. Any feed reader
				can import it.
			</p>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an API endpoint, not a page -->
			<Button href="/api/v1/opml" download>
				{#snippet icon()}<Download />{/snippet}
				Download OPML
			</Button>
		</Card>
	</div>

	{#if job}
		<Card aria-live="polite" aria-labelledby="import-result">
			<h2 id="import-result">
				{job.status === 'done' ? 'Import finished' : 'Importing'}{job.fileName
					? `: ${job.fileName}`
					: ''}
			</h2>
			<dl>
				<div>
					<dt>Feeds in the file</dt>
					<dd>{job.feeds}</dd>
				</div>
				<div>
					<dt>Added</dt>
					<dd>{job.added}</dd>
				</div>
				<div>
					<dt>Skipped (already followed)</dt>
					<dd>{job.skipped}</dd>
				</div>
				<div>
					<dt>Invalid</dt>
					<dd>{job.invalid.length}</dd>
				</div>
			</dl>

			{#if job.fetch.total}
				<div class="fetch">
					<h3>First fetch</h3>
					<label>
						{job.fetch.done} of {job.fetch.total} feeds fetched
						<progress value={job.fetch.done} max={job.fetch.total}></progress>
					</label>
					<p class="note">
						{job.fetch.ok} OK, {job.fetch.failed.length} failed, {job.fetch.newItems} new items.
					</p>
				</div>
				{#if job.fetch.failed.length}
					<details>
						<summary>Feeds that failed ({job.fetch.failed.length})</summary>
						<ul>
							{#each job.fetch.failed as failure (failure.url)}
								<li>
									{failure.title ?? failure.url}: {failure.error}<br /><small>{failure.url}</small>
								</li>
							{/each}
						</ul>
					</details>
				{/if}
			{/if}

			{#if job.invalid.length}
				<details>
					<summary>Entries that couldn't be imported ({job.invalid.length})</summary>
					<ul>
						{#each job.invalid as entry, i (i)}
							<li>{entry.title ?? entry.url ?? 'Untitled'}: {entry.reason}</li>
						{/each}
					</ul>
				</details>
			{/if}
		</Card>
	{/if}
</main>

<style>
	.columns {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
		gap: var(--space-5);
		align-items: start;
	}

	.note {
		color: var(--ink-2);
		max-width: var(--measure);
	}

	form {
		display: grid;
		gap: var(--space-4);
		justify-items: start;
	}

	form :global(.toggle) {
		width: 100%;
	}

	.fetch {
		display: grid;
		gap: var(--space-2);
	}

	ul {
		margin: var(--space-2) 0 0;
		padding-left: var(--space-5);
		display: grid;
		gap: var(--space-2);
		font-size: var(--text-sm);
		color: var(--ink-2);
	}
</style>
