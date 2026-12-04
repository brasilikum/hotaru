<script lang="ts">
	import type { ApiTokenScope } from '@hotaru/sdk';
	import { Check, Copy, Plus } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Tag from '#lib/components/ui/Tag.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { dateTime } from '#lib/dates.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** What each scope may do (API_TOKEN_SCOPES in packages/sdk). */
	const SCOPES: Record<ApiTokenScope, { label: string; hint: string }> = {
		read: { label: 'Read', hint: 'Reads only.' },
		cron: {
			label: 'Read and start work',
			hint: 'Also starts work: fetching a source, grouping topics, a taste review, running an item’s pipeline again.'
		},
		subscribe: {
			label: 'Read and follow feeds',
			hint: 'Also finds feeds and follows them, and changes nothing else. For the browser extension.'
		},
		write: { label: 'Read and write', hint: 'Everything a token may do.' }
	};
	let scope = $state<ApiTokenScope>('read');

	/** Creating and revoking, through /api/v1/tokens. Only a logged-in browser may. */
	const tokens = new Submission<{ created?: { name: string; token: string } }>();
	const form = $derived(tokens.result);

	const create = tokens.handle(async (fields, element) => {
		const { token, secret } = await api.createApiToken({
			name: String(fields.get('name') ?? '').trim(),
			scope: fields.get('scope') as ApiTokenScope
		});
		element.reset();
		scope = 'read';
		return { created: { name: token.name, token: secret } };
	});

	const revoke = tokens.handle(async (fields) => {
		confirmOpen = false;
		await api.revokeApiToken(String(fields.get('id')));
		return {};
	});
	const dates = dateSettings();
	const date = (d: Date | null) => (d ? dateTime(d, dates()) : '—');

	/** The token waiting for the revoke confirmation. */
	let revoking = $state<{ id: string; name: string } | null>(null);
	let confirmOpen = $state(false);
	let copied = $state(false);

	function askRevoke(token: { id: string; name: string }) {
		revoking = token;
		confirmOpen = true;
	}

	async function copy(value: string) {
		await navigator.clipboard.writeText(value);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}
</script>

<svelte:head>
	<title>API tokens · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>API tokens</h1>
		<p class="lede">
			For clients without a browser: the CLI, the browser extension, the TUI, Pi agents, cron jobs.
			Send the token as
			<code>Authorization: Bearer …</code>. A token can’t make or revoke tokens; only this page can.
		</p>
	</header>

	{#if form?.created}
		<Card aria-live="polite" class="created">
			<h2>Token “{form.created.name}” created</h2>
			<p class="note">Copy it now. It is shown only once.</p>
			<div class="copy-row">
				<input readonly value={form.created.token} aria-label="New token" />
				<Button onclick={() => copy(form.created!.token)}>
					{#snippet icon()}{#if copied}<Check />{:else}<Copy />{/if}{/snippet}
					{copied ? 'Copied' : 'Copy'}
				</Button>
			</div>
		</Card>
	{/if}
	{#if tokens.message}<p role="alert">{tokens.message}</p>{/if}

	<Card>
		<h2>New token</h2>
		<form class="create" onsubmit={create}>
			<label>Name <input name="name" required maxlength="100" placeholder="Laptop CLI" /></label>
			<label>
				Scope
				<select name="scope" bind:value={scope} aria-describedby="scope-hint">
					{#each Object.entries(SCOPES) as [value, { label }] (value)}
						<option {value}>{label}</option>
					{/each}
				</select>
			</label>
			<p id="scope-hint" class="note">{SCOPES[scope].hint}</p>
			<Button variant="primary" disabled={tokens.pending}>
				{#snippet icon()}<Plus />{/snippet}
				Create token
			</Button>
		</form>
	</Card>

	{#if data.tokens.length}
		<div class="table-scroll">
			<table>
				<thead>
					<tr>
						<th>Name</th>
						<th>Token</th>
						<th>Scope</th>
						<th>Created</th>
						<th>Last used</th>
						<th><span class="visually-hidden">Actions</span></th>
					</tr>
				</thead>
				<tbody>
					{#each data.tokens as token (token.id)}
						<tr>
							<td class="name">{token.name}</td>
							<td><code>{token.prefix}…</code></td>
							<td>
								<Tag tone={token.scope === 'read' ? 'neutral' : 'lantern'}>
									{SCOPES[token.scope].label}
								</Tag>
							</td>
							<td>{date(token.createdAt)}</td>
							<td>{date(token.lastUsedAt)}</td>
							<td class="actions">
								<Button variant="ghost" size="sm" onclick={() => askRevoke(token)}>Revoke</Button>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{:else}
		<p class="lede">No tokens yet.</p>
	{/if}
</main>

<Dialog bind:open={confirmOpen} title="Revoke “{revoking?.name}”?">
	<p>Clients that use this token stop working right away. This can't be undone.</p>
	{#snippet actions()}
		<Button onclick={() => (confirmOpen = false)}>Cancel</Button>
		<form onsubmit={revoke}>
			<input type="hidden" name="id" value={revoking?.id} />
			<Button variant="danger">Revoke token</Button>
		</form>
	{/snippet}
</Dialog>

<style>
	.note {
		color: var(--ink-2);
	}

	.copy-row {
		display: flex;
		gap: var(--space-2);
		align-items: center;
	}

	.copy-row input {
		margin: 0;
		font-family: var(--font-mono);
		font-size: var(--text-sm);
	}

	:global(.created) {
		border-color: color-mix(in srgb, var(--firefly-line) 35%, transparent);
	}

	.create {
		display: grid;
		grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto;
		gap: var(--space-4);
		align-items: end;
	}

	@media (max-width: 719px) {
		.create {
			grid-template-columns: 1fr;
		}
	}

	td {
		white-space: nowrap;
		color: var(--ink-2);
	}

	td.name {
		color: var(--ink);
		font-weight: var(--weight-medium);
	}

	td.actions {
		text-align: right;
		padding-block: var(--space-1);
	}
</style>
