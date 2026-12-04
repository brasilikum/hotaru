<script lang="ts">
	import { HotaruApiError } from '@hotaru/sdk';
	import { Bookmark, ExternalLink } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import { collectionOptions, indented } from '#lib/raindrop.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { FormProblem, Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let confirmDisconnect = $state(false);

	/** Connecting, settings and disconnecting, through /api/v1/integrations/raindrop. */
	const raindrop = new Submission<{ connected?: true; saved?: true; disconnected?: true }>();
	const form = $derived(raindrop.result);
	let connecting = $state(false);

	const connect = raindrop.handle(async (fields, element) => {
		const token = String(fields.get('token') ?? '').trim();
		connecting = true;
		try {
			await api.connectRaindrop(token);
			element.reset();
			return { connected: true };
		} catch (e) {
			if (e instanceof HotaruApiError && e.status === 422) {
				const message = 'Raindrop doesn’t accept this token. Copy the test token again.';
				throw new FormProblem(message);
			}
			throw e;
		} finally {
			connecting = false;
		}
	});

	const saveSettings = raindrop.handle(async (fields) => {
		const collection = Number(fields.get('defaultCollectionId'));
		await api.updateRaindrop({
			defaultCollectionId: Number.isInteger(collection) ? collection : undefined,
			askOnSave: fields.get('askOnSave') === 'on'
		});
		return { saved: true };
	});

	const disconnect = raindrop.handle(async () => {
		await api.disconnectRaindrop();
		return { disconnected: true };
	});
	const options = $derived(collectionOptions(data.collections));
	const dates = dateSettings();
	const date = (d: Date) => shortDate(d, dates());

	/** Settings save as soon as they change. */
	const submit = (event: Event) =>
		(event.currentTarget as HTMLInputElement | HTMLSelectElement).form?.requestSubmit();
</script>

<svelte:head>
	<title>Raindrop.io · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Raindrop.io</h1>
		<p class="lede">
			Save items to your Raindrop with the bookmark button on a card, or press <kbd>b</kbd>. Title,
			link, excerpt, image and tags go straight to Raindrop, without n8n in between.
		</p>
	</header>

	{#if raindrop.message}<p role="alert">{raindrop.message}</p>{/if}
	{#if form?.disconnected}<p role="status">
			Raindrop is disconnected. Saved items stay saved.
		</p>{/if}

	{#if data.connection}
		{#if data.connection.lastError}
			<p role="alert">{data.connection.lastError} Paste a new test token below.</p>
		{/if}

		<Card>
			<h2>Connected</h2>
			<dl class="facts">
				<dt>Account</dt>
				<dd>{data.connection.account ?? 'Unknown'}</dd>
				<dt>Since</dt>
				<dd>{date(data.connection.connectedAt)}</dd>
			</dl>

			<form class="settings-form" onsubmit={saveSettings}>
				<label>
					Save to
					{#if data.choicesError}
						<span class="note">Couldn’t load your collections: {data.choicesError}</span>
						<input
							type="hidden"
							name="defaultCollectionId"
							value={data.connection.defaultCollectionId}
						/>
					{:else}
						<select
							name="defaultCollectionId"
							value={data.connection.defaultCollectionId}
							onchange={submit}
						>
							{#each options as option (option.id)}
								<option value={option.id}>{indented(option)}</option>
							{/each}
						</select>
					{/if}
				</label>
				<Toggle
					name="askOnSave"
					checked={data.connection.askOnSave}
					onchange={submit}
					label="Ask for the collection and tags"
					hint="Off, the bookmark button saves at once to the collection above."
				/>
			</form>
			<div class="actions">
				<Button variant="ghost" onclick={() => (confirmDisconnect = true)}>Disconnect</Button>
			</div>
		</Card>
	{/if}

	<Card>
		<h2>{data.connection ? 'Use another token' : 'Connect'}</h2>
		<ol class="steps">
			<li>
				In Raindrop, open
				<a
					href="https://app.raindrop.io/settings/integrations"
					target="_blank"
					rel="noopener noreferrer"
					>Settings → Integrations <ExternalLink aria-hidden="true" class="inline-icon" /></a
				>.
			</li>
			<li>Under “For Developers”, create a new app. Any name works, such as “Hotaru”.</li>
			<li>Open the app, choose “Create test token”, and paste the token here.</li>
		</ol>
		<p class="note">
			The token is checked with Raindrop and stored encrypted. It gives access to your bookmarks
			only.
		</p>
		<form class="connect" onsubmit={connect}>
			<label>
				Test token
				<input
					name="token"
					type="password"
					required
					autocomplete="off"
					spellcheck="false"
					maxlength="500"
				/>
			</label>
			<Button variant="primary" loading={connecting}>
				{#snippet icon()}<Bookmark />{/snippet}
				{data.connection ? 'Replace token' : 'Connect'}
			</Button>
		</form>
	</Card>
</main>

<Dialog bind:open={confirmDisconnect} title="Disconnect Raindrop?">
	<p>
		Hotaru forgets the token and can’t save to Raindrop until you connect again. Your bookmarks in
		Raindrop stay, and saved items keep their saved mark.
	</p>
	{#snippet actions()}
		<Button onclick={() => (confirmDisconnect = false)}>Cancel</Button>
		<form
			onsubmit={(event) => {
				confirmDisconnect = false;
				disconnect(event);
			}}
		>
			<Button variant="danger">Disconnect</Button>
		</form>
	{/snippet}
</Dialog>

<style>
	.note {
		color: var(--ink-2);
	}

	.facts {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: var(--space-2) var(--space-4);
		margin: 0 0 var(--space-3);
	}

	.facts dt {
		color: var(--ink-3);
	}

	.facts dd {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--weight-medium);
		overflow-wrap: anywhere;
	}

	.settings-form {
		display: grid;
		gap: var(--space-3);
	}

	.steps {
		display: grid;
		gap: var(--space-2);
		margin: 0 0 var(--space-3);
		padding-left: 1.4em;
		color: var(--ink-2);
	}

	.steps :global(.inline-icon) {
		width: 0.9em;
		height: 0.9em;
		vertical-align: -0.1em;
	}

	.connect {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: var(--space-4);
		align-items: end;
		margin-top: var(--space-3);
	}

	.actions {
		display: flex;
		gap: var(--space-2);
		margin-top: var(--space-3);
		padding-top: var(--space-3);
		border-top: 1px solid var(--line);
	}

	@media (max-width: 719px) {
		.connect {
			grid-template-columns: 1fr;
		}
	}
</style>
