<!--
	@component
	The settings page of Readwise Reader or MyMind (SI-562): connecting, the routing (what sends an
	item on by itself, and which kinds of item), where items go and with which tags, and the latest
	sends with their status, each failed one with a button to try again.
-->
<script lang="ts">
	import { HotaruApiError, type ItemFormat, type ReadwiseLocation } from '@hotaru/sdk';
	import { BookOpen, Brain, ExternalLink, RotateCw } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import TagInput from '#lib/components/ui/TagInput.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { FormProblem, Submission } from '#lib/submit.svelte.ts';
	import { FORMAT_LABELS, LOCATION_LABELS, SERVICE_LABELS, type ForwardKind } from './labels.ts';

	interface Connection {
		account: string | null;
		sendOn: ('star' | 'raindrop')[];
		formats: ItemFormat[];
		longReadMinutes: number;
		tags: string[];
		location?: ReadwiseLocation;
		spaceId?: string | null;
		lastError: string | null;
		connectedAt: Date;
	}

	interface RecentSend {
		itemId: string;
		title: string;
		status: 'saving' | 'saved' | 'failed';
		trigger: 'rule' | 'star' | 'raindrop' | null;
		format: ItemFormat | null;
		error: string | null;
		nextAttemptAt: Date | null;
		updatedAt: Date;
	}

	type Props = {
		kind: ForwardKind;
		connection: Connection | null;
		raindropConnected: boolean;
		spaces?: { id: string; name: string }[];
		spacesError?: string | null;
		recent: RecentSend[];
	};

	let {
		kind,
		connection,
		raindropConnected,
		spaces = [],
		spacesError = null,
		recent
	}: Props = $props();

	const label = $derived(SERVICE_LABELS[kind]);
	const dates = dateSettings();
	const date = (d: Date) => shortDate(d, dates());

	let confirmDisconnect = $state(false);
	let connecting = $state(false);
	// The connection's tags, until the field changes them; a reload after saving resets them.
	let tags = $derived([...(connection?.tags ?? [])]);
	let tagField = $state<ReturnType<typeof TagInput>>();

	const submission = new Submission<{
		connected?: true;
		saved?: true;
		disconnected?: true;
		retried?: true;
	}>();
	const form = $derived(submission.result);

	const connect = submission.handle(async (fields, element) => {
		connecting = true;
		try {
			if (kind === 'readwise') {
				await api.connectReadwise(String(fields.get('token') ?? '').trim());
			} else {
				await api.connectMymind({
					keyId: String(fields.get('keyId') ?? '').trim(),
					secret: String(fields.get('secret') ?? '').trim()
				});
			}
			element.reset();
			return { connected: true };
		} catch (e) {
			if (e instanceof HotaruApiError && e.status === 422) {
				throw new FormProblem(
					kind === 'readwise'
						? 'Readwise doesn’t accept this token. Copy it again from readwise.io/access_token.'
						: 'MyMind doesn’t accept this key. Check the ID and the secret, or create a new key.'
				);
			}
			throw e;
		} finally {
			connecting = false;
		}
	});

	const saveRouting = submission.handle(async (fields) => {
		tagField?.commit();
		const routing = {
			sendOn: fields.getAll('sendOn').map(String) as ('star' | 'raindrop')[],
			formats: fields.getAll('formats').map(String) as ItemFormat[],
			longReadMinutes: Math.round(Number(fields.get('longReadMinutes')) || 5),
			tags
		};
		if (kind === 'readwise') {
			await api.updateReadwise({
				...routing,
				location: String(fields.get('location') ?? 'new') as ReadwiseLocation
			});
		} else {
			const spaceId = String(fields.get('spaceId') ?? '');
			await api.updateMymind({ ...routing, spaceId: spaceId || null });
		}
		return { saved: true };
	});

	const disconnect = submission.handle(async () => {
		if (kind === 'readwise') await api.disconnectReadwise();
		else await api.disconnectMymind();
		return { disconnected: true };
	});

	const retry = (itemId: string) =>
		submission.run(async () => {
			try {
				if (kind === 'readwise') await api.sendToReadwise(itemId);
				else await api.sendToMymind(itemId);
			} catch (e) {
				// 502: it failed again, and the list shows why.
				if (!(e instanceof HotaruApiError && e.status === 502)) throw e;
			}
			return { retried: true };
		});

	const statusLabel = (send: RecentSend) =>
		send.status === 'saved'
			? 'Sent'
			: send.status === 'failed'
				? 'Failed'
				: send.trigger && !send.format && send.trigger !== 'rule'
					? 'Waiting for the text'
					: 'Queued';

	const triggerLabel = (send: RecentSend) =>
		send.trigger === 'raindrop'
			? 'after the Raindrop save'
			: send.trigger === 'star'
				? 'after the star'
				: send.trigger === 'rule'
					? 'by a rule'
					: 'by hand';
</script>

<svelte:head>
	<title>{label} · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>{label}</h1>
		<p class="lede">
			{#if kind === 'readwise'}
				Long reads and videos go on to Readwise Reader by themselves, after you save them to
				Raindrop.io or star them, as the n8n chain did. Or send any item from the reader.
			{:else}
				Everything you save goes on to MyMind by itself, after you save it to Raindrop.io or star
				it, as the n8n chain did. Or send any item from the reader.
			{/if}
		</p>
	</header>

	{#if submission.message}<p role="alert">{submission.message}</p>{/if}
	{#if form?.disconnected}<p role="status">
			{label} is disconnected. Sent items stay sent.
		</p>{/if}
	{#if form?.saved}<p role="status">Saved.</p>{/if}

	{#if connection}
		{#if connection.lastError}
			<p role="alert">
				{connection.lastError}
				{kind === 'readwise' ? 'Paste a new token below.' : 'Paste a new access key below.'}
			</p>
		{/if}

		<Card>
			<h2>Connected</h2>
			<dl class="facts">
				{#if connection.account}
					<dt>Access key</dt>
					<dd>{connection.account}</dd>
				{/if}
				<dt>Since</dt>
				<dd>{date(connection.connectedAt)}</dd>
			</dl>
			<div class="actions">
				<Button variant="ghost" onclick={() => (confirmDisconnect = true)}>Disconnect</Button>
			</div>
		</Card>

		<Card>
			<h2>What goes to {label}</h2>
			<form class="settings-form" onsubmit={saveRouting}>
				<fieldset>
					<legend>Send on its own when</legend>
					<Toggle
						name="sendOn"
						value="raindrop"
						checked={connection.sendOn.includes('raindrop')}
						label="You save an item to Raindrop.io"
						hint={raindropConnected
							? 'By the bookmark button or by a rule'
							: 'Raindrop.io isn’t connected, so this does nothing for now'}
					/>
					<Toggle
						name="sendOn"
						value="star"
						checked={connection.sendOn.includes('star')}
						label="You star an item"
						hint="By the star or by a rule"
					/>
				</fieldset>

				<fieldset>
					<legend>Which items</legend>
					{#each ['long', 'video', 'quick'] as const as format (format)}
						<Toggle
							name="formats"
							value={format}
							checked={connection.formats.includes(format)}
							label={FORMAT_LABELS[format].label}
							hint={FORMAT_LABELS[format].hint}
						/>
					{/each}
					<label class="inline">
						A long read takes at least
						<input
							name="longReadMinutes"
							type="number"
							min="1"
							max="120"
							step="1"
							value={connection.longReadMinutes}
						/>
						minutes
					</label>
					<p class="note">
						Hotaru judges an item by its type and the length of the text it extracted, the reading
						time on its card. It waits for the text up to an hour after the item arrived.
					</p>
				</fieldset>

				{#if kind === 'readwise'}
					<label>
						Put new documents in
						<select name="location" value={connection.location ?? 'new'}>
							{#each Object.entries(LOCATION_LABELS) as [value, name] (value)}
								<option {value}>{name}</option>
							{/each}
						</select>
					</label>
				{:else}
					<label>
						Put items in the space
						{#if spacesError}
							<span class="note">Couldn’t load your spaces: {spacesError}</span>
							<input type="hidden" name="spaceId" value={connection.spaceId ?? ''} />
						{:else}
							<select name="spaceId" value={connection.spaceId ?? ''}>
								<option value="">No space</option>
								{#each spaces as space (space.id)}
									<option value={space.id}>{space.name}</option>
								{/each}
							</select>
						{/if}
					</label>
				{/if}

				<TagInput
					bind:this={tagField}
					bind:tags
					label="Tags on every item"
					id="{kind}-tags"
					maxTags={30}
					maxLength={100}
					hint="Rules can add their own."
				/>

				<div class="save">
					<Button variant="primary" type="submit" loading={submission.pending}>Save</Button>
				</div>
			</form>
		</Card>

		<Card>
			<h2>Latest</h2>
			{#if recent.length}
				<ul class="recent">
					{#each recent as send (send.itemId)}
						<li class={send.status}>
							<span class="title">{send.title}</span>
							<span class="meta">
								<span class="status">{statusLabel(send)}</span>
								{triggerLabel(send)}{#if send.format}, {FORMAT_LABELS[send.format].short}{/if}, {date(
									send.updatedAt
								)}
							</span>
							{#if send.status === 'failed'}
								<span class="error">{send.error}</span>
								<Button
									size="sm"
									variant="ghost"
									onclick={() => retry(send.itemId)}
									aria-label="Try “{send.title}” again"
								>
									{#snippet icon()}<RotateCw />{/snippet}
									Try again
								</Button>
							{/if}
						</li>
					{/each}
				</ul>
			{:else}
				<p class="note">Nothing sent yet.</p>
			{/if}
		</Card>
	{/if}

	<Card>
		<h2>
			{connection ? (kind === 'readwise' ? 'Use another token' : 'Use another key') : 'Connect'}
		</h2>
		{#if kind === 'readwise'}
			<ol class="steps">
				<li>
					Open
					<a href="https://readwise.io/access_token" target="_blank" rel="noopener noreferrer"
						>readwise.io/access_token <ExternalLink aria-hidden="true" class="inline-icon" /></a
					> and get your access token.
				</li>
				<li>Paste it here.</li>
			</ol>
		{:else}
			<ol class="steps">
				<li>
					In MyMind, open
					<a href="https://access.mymind.com/extensions" target="_blank" rel="noopener noreferrer"
						>Extensions <ExternalLink aria-hidden="true" class="inline-icon" /></a
					> and create an access key with full access. Any name works, such as “Hotaru”.
				</li>
				<li>Paste its ID and its secret here. MyMind shows the secret only once.</li>
			</ol>
		{/if}
		<p class="note">
			{kind === 'readwise' ? 'The token' : 'The key'} is checked with {label} and stored encrypted.
		</p>
		<form class={['connect', kind]} onsubmit={connect}>
			{#if kind === 'readwise'}
				<label>
					Access token
					<input
						name="token"
						type="password"
						required
						autocomplete="off"
						spellcheck="false"
						maxlength="500"
					/>
				</label>
			{:else}
				<label>
					Key ID
					<input name="keyId" required autocomplete="off" spellcheck="false" maxlength="200" />
				</label>
				<label>
					Secret
					<input
						name="secret"
						type="password"
						required
						autocomplete="off"
						spellcheck="false"
						maxlength="200"
					/>
				</label>
			{/if}
			<Button variant="primary" loading={connecting}>
				{#snippet icon()}{#if kind === 'readwise'}<BookOpen />{:else}<Brain />{/if}{/snippet}
				{connection ? 'Replace' : 'Connect'}
			</Button>
		</form>
	</Card>
</main>

<Dialog bind:open={confirmDisconnect} title="Disconnect {label}?">
	<p>
		Hotaru forgets {kind === 'readwise' ? 'the token' : 'the access key'} and sends nothing to {label}
		until you connect again. What’s in {label} stays, and sent items keep their mark.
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

	.inline {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	.inline input {
		width: 5em;
	}

	.save {
		display: flex;
		justify-content: flex-end;
	}

	.recent {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.recent li {
		display: grid;
		gap: var(--space-1);
		padding-bottom: var(--space-3);
		border-bottom: 1px solid var(--line);
	}

	.recent li:last-child {
		padding-bottom: 0;
		border-bottom: 0;
	}

	.recent .title {
		font-weight: var(--weight-medium);
		overflow-wrap: anywhere;
	}

	.recent .meta {
		font-size: var(--text-sm);
		color: var(--ink-3);
	}

	.recent .status {
		color: var(--ink-2);
		font-weight: var(--weight-medium);
	}

	.recent .saved .status {
		color: var(--firefly-line);
	}

	.recent .failed .status,
	.recent .error {
		color: var(--ember);
	}

	.recent .error {
		font-size: var(--text-sm);
	}

	.recent :global(button) {
		justify-self: start;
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

	.connect.mymind {
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
	}

	@media (max-width: 719px) {
		.connect,
		.connect.mymind {
			grid-template-columns: 1fr;
		}
	}
</style>
