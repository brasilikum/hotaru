<script lang="ts">
	import type { Invite, Quotas, RegistrationMode } from '@hotaru/sdk';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Tag from '#lib/components/ui/Tag.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { dateTime } from '#lib/dates.ts';
	import { usd } from '#lib/money.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { FormProblem, Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	type Account = (typeof data.accounts)[number];

	const dates = dateSettings();
	const date = (d: Date | null) => (d ? dateTime(d, dates()) : '—');
	const MB = 1024 * 1024;
	const megabytes = (bytes: number) =>
		`${(bytes / MB).toLocaleString('en-US', { maximumFractionDigits: 1 })} MB`;
	const count = (n: number) => n.toLocaleString('en-US');

	const LIMITS: { key: keyof Quotas; label: string; unit: string; step: string }[] = [
		{ key: 'maxSources', label: 'Sources', unit: 'sources', step: '1' },
		{ key: 'maxStorageMb', label: 'Text kept', unit: 'MB', step: '1' },
		{ key: 'maxAiBudgetUsd', label: 'Highest AI budget', unit: 'dollars a month', step: '0.01' }
	];

	/** A number from a field; empty is `empty`. */
	function limit(fields: FormData, key: string, empty: null | undefined) {
		const raw = String(fields.get(key) ?? '')
			.trim()
			.replace(',', '.');
		if (raw === '') return empty;
		const value = Number(raw);
		if (!Number.isFinite(value) || value < 0) throw new FormProblem('Enter limits of 0 or more.');
		return value;
	}

	const defaults = new Submission();
	const saveDefaults = defaults.handle(async (fields) => {
		const patch: Partial<Quotas> = {};
		for (const { key } of LIMITS) {
			const value = limit(fields, key, undefined);
			if (typeof value === 'number') patch[key] = value;
		}
		await api.setDefaultQuotas(patch);
		return true as const;
	});

	const change = new Submission();
	const setStatus = (account: Account, status: 'active' | 'suspended') =>
		change.run(async () => {
			await api.updateAdminAccount(account.id, { status });
			return true as const;
		});

	let editing = $state<Account | null>(null);
	let limitsOpen = $state(false);
	const saveLimits = change.handle(async (fields) => {
		const limits = Object.fromEntries(LIMITS.map(({ key }) => [key, limit(fields, key, null)]));
		await api.updateAdminAccount(editing!.id, { limits });
		limitsOpen = false;
		return true as const;
	});

	let deleting = $state<Account | null>(null);
	let deleteOpen = $state(false);
	const remove = change.handle(async () => {
		await api.deleteAdminAccount(deleting!.id);
		deleteOpen = false;
		return true as const;
	});

	// Registration and invites (SI-564)
	const MODES: { mode: RegistrationMode; label: string; note: string }[] = [
		{ mode: 'off', label: 'Off', note: 'Nobody new. Accounts come from the admin CLI.' },
		{ mode: 'invite', label: 'Invite only', note: 'People with an invite link below.' },
		{
			mode: 'open',
			label: 'Open',
			note: 'Anyone, who then confirms their email. Invite links work too.'
		}
	];
	const registration = new Submission();
	const setMode = (mode: RegistrationMode) =>
		registration.run(async () => {
			await api.setRegistrationMode(mode);
			return true as const;
		});

	/** The invite just made: its link, and whether it was emailed (SI-575). False: none to show. */
	type Made = { url: string; email: string | null; emailed: boolean };
	const invites = new Submission<Made | false>();
	let copied = $state(false);
	const makeInvite = invites.handle(async (fields, form) => {
		const email = String(fields.get('email') ?? '').trim() || null;
		const { url, emailed } = await api.createInvite({ email });
		form.reset();
		copied = false;
		return { url, email, emailed };
	});
	const revoke = (invite: Invite) =>
		invites.run(async () => {
			await api.revokeInvite(invite.id);
			return false as const;
		});
	async function copy(url: string) {
		try {
			await navigator.clipboard.writeText(url);
			copied = true;
		} catch {
			copied = false;
		}
	}
	const INVITE_STATUS: Record<Invite['status'], string> = {
		open: 'Open',
		used: 'Used',
		expired: 'Expired',
		revoked: 'Revoked'
	};

	function editLimits(account: Account) {
		editing = account;
		limitsOpen = true;
	}

	function askDelete(account: Account) {
		deleting = account;
		deleteOpen = true;
	}
</script>

<svelte:head>
	<title>Accounts · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Accounts</h1>
		<p class="lede">
			Everyone on this instance, what they use, and their limits. Admins have no limits. A lower
			limit removes nothing: an account over it can’t add more until it’s under.
		</p>
	</header>

	<Card>
		<h2>Default limits</h2>
		<p class="note">For accounts without limits of their own.</p>
		<form class="limits" onsubmit={saveDefaults}>
			{#each LIMITS as { key, label, unit, step } (key)}
				<label>
					{label} <span class="unit">({unit})</span>
					<input name={key} type="number" min="0" {step} value={data.defaults[key]} required />
				</label>
			{/each}
			<Button variant="primary" disabled={defaults.pending}>Save</Button>
		</form>
		{#if defaults.message}<p role="alert" class="error">{defaults.message}</p>{/if}
		{#if defaults.saved}<p role="status" class="note">Saved.</p>{/if}
	</Card>

	<Card>
		<h2>Registration</h2>
		<fieldset class="modes" disabled={registration.pending}>
			<legend class="visually-hidden">Who may register</legend>
			{#each MODES as { mode, label, note } (mode)}
				<label class="mode">
					<input
						type="radio"
						name="registration"
						value={mode}
						checked={data.registration.mode === mode}
						onchange={() => setMode(mode)}
					/>
					<span><strong>{label}</strong> <span class="note">{note}</span></span>
				</label>
			{/each}
		</fieldset>
		{#if registration.message}<p role="alert" class="error">{registration.message}</p>{/if}
		{#if !data.registration.emailDelivers}
			<p class="note">
				This instance doesn’t send email yet (set <code>RESEND_API_KEY</code> and
				<code>EMAIL_FROM</code>): confirmation and reset links are written to the server log, and
				invite links aren’t emailed.
			</p>
		{:else if data.mail.lastError}
			<p role="alert" class="error mail">
				The last email from <code>{data.mail.from}</code> failed on {dateTime(
					data.mail.lastError.at,
					dates()
				)}:
				{data.mail.lastError.message}. Check the domain and the API key in Resend.
			</p>
		{:else}
			<p class="note">
				Email goes out through Resend from <code>{data.mail.from}</code>.
				{data.mail.lastSentAt
					? `Last sent on ${dateTime(data.mail.lastSentAt, dates())}.`
					: 'Nothing sent since the server started.'}
			</p>
		{/if}

		<h3>Invites</h3>
		{#if data.registration.mode === 'off'}
			<p class="note">Invites work while registration is invite only or open.</p>
		{/if}
		<form class="invite" onsubmit={makeInvite}>
			<label>
				Email
				<span class="unit"
					>(optional: only this address may use it{data.registration.emailDelivers
						? ', and the link is emailed there'
						: ''})</span
				>
				<input name="email" type="email" autocomplete="off" placeholder="anyone with the link" />
			</label>
			<Button variant="primary" disabled={invites.pending}>Make invite link</Button>
		</form>
		{#if invites.message}<p role="alert" class="error">{invites.message}</p>{/if}
		{#if invites.result}
			{@const made = invites.result}
			<div class="new-invite" role="status">
				{#if made.emailed}
					<p>
						Emailed the invite to <strong>{made.email}</strong>. It works once, for 14 days. The
						link, should the email not arrive, shown only now:
					</p>
				{:else if made.email && data.registration.emailDelivers}
					<p>
						Couldn’t email the invite to <strong>{made.email}</strong>. Pass this link on yourself.
						It’s shown only now, works once, and for 14 days.
					</p>
				{:else}
					<p>Pass this link on. It’s shown only now, works once, and for 14 days.</p>
				{/if}
				<div class="link">
					<input readonly value={made.url} aria-label="Invite link" />
					<Button size="sm" onclick={() => copy(made.url)}>{copied ? 'Copied' : 'Copy'}</Button>
				</div>
			</div>
		{/if}
		{#if data.registration.invites.length}
			<div class="table-scroll">
				<table>
					<thead>
						<tr>
							<th>For</th>
							<th>Status</th>
							<th>Made</th>
							<th>Expires</th>
							<th><span class="visually-hidden">Actions</span></th>
						</tr>
					</thead>
					<tbody>
						{#each data.registration.invites as invite (invite.id)}
							<tr>
								<td>{invite.email ?? 'Anyone with the link'}</td>
								<td>
									{INVITE_STATUS[invite.status]}{#if invite.usedBy}: {invite.usedBy}{/if}
								</td>
								<td>{date(new Date(invite.createdAt))}</td>
								<td>{date(new Date(invite.expiresAt))}</td>
								<td class="actions">
									{#if invite.status === 'open'}
										<Button
											variant="ghost"
											size="sm"
											disabled={invites.pending}
											onclick={() => revoke(invite)}>Revoke</Button
										>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</Card>

	{#if change.message}<p role="alert" class="error">{change.message}</p>{/if}

	<div class="table-scroll">
		<table>
			<thead>
				<tr>
					<th>Account</th>
					<th>Status</th>
					<th class="number">Sources</th>
					<th class="number">Text kept</th>
					<th class="number">AI this month</th>
					<th>Last seen</th>
					<th><span class="visually-hidden">Actions</span></th>
				</tr>
			</thead>
			<tbody>
				{#each data.accounts as account (account.id)}
					<tr>
						<td class="name">
							{account.name}
							<span class="email">{account.email}</span>
						</td>
						<td>
							<span class="tags">
								{#if account.role === 'admin'}<Tag tone="lantern">Admin</Tag>{/if}
								{#if account.status !== 'active'}<Tag tone="ember"
										>{account.status === 'suspended' ? 'Suspended' : 'Email not confirmed'}</Tag
									>{/if}
								{#each account.over as kind (kind)}
									<Tag tone="ember">Over {kind === 'sources' ? 'sources' : 'storage'}</Tag>
								{/each}
							</span>
						</td>
						<td class="number">
							{count(account.sources)}{#if account.limits}
								<span class="of">/ {count(account.limits.maxSources)}</span>{/if}
						</td>
						<td class="number">
							{megabytes(account.storageBytes)}{#if account.limits}
								<span class="of">/ {account.limits.maxStorageMb} MB</span>{/if}
						</td>
						<td class="number">
							{usd(account.aiSpentUsd)}{#if account.limits}
								<span class="of">/ {usd(account.limits.maxAiBudgetUsd)}</span>{/if}
						</td>
						<td>{date(account.lastSeenAt)}</td>
						<td class="actions">
							{#if account.id !== data.me}
								{#if account.status === 'suspended'}
									<Button
										variant="ghost"
										size="sm"
										disabled={change.pending}
										onclick={() => setStatus(account, 'active')}>Reactivate</Button
									>
								{:else}
									<Button
										variant="ghost"
										size="sm"
										disabled={change.pending}
										onclick={() => setStatus(account, 'suspended')}>Suspend</Button
									>
								{/if}
							{/if}
							{#if account.role !== 'admin'}
								<Button variant="ghost" size="sm" onclick={() => editLimits(account)}
									>Limits…</Button
								>
							{/if}
							{#if account.id !== data.me}
								<Button variant="ghost" size="sm" onclick={() => askDelete(account)}>Delete…</Button
								>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</main>

<Dialog bind:open={limitsOpen} title="Limits of {editing?.name}">
	<form id="account-limits" class="limits dialog" onsubmit={saveLimits}>
		<p class="note">Leave a field empty for the default.</p>
		{#each LIMITS as { key, label, unit, step } (key)}
			<label>
				{label} <span class="unit">({unit})</span>
				<input
					name={key}
					type="number"
					min="0"
					{step}
					value={editing?.overrides[key] ?? ''}
					placeholder={String(data.defaults[key])}
				/>
			</label>
		{/each}
	</form>
	{#snippet actions()}
		<Button onclick={() => (limitsOpen = false)}>Cancel</Button>
		<Button variant="primary" type="submit" form="account-limits" disabled={change.pending}
			>Save limits</Button
		>
	{/snippet}
</Dialog>

<Dialog bind:open={deleteOpen} title="Delete {deleting?.name}’s account?">
	<p>
		Their subscriptions, items, keywords, rules, tokens and connections go at once, with the sources
		nobody else follows. This can’t be undone. Suspending keeps everything.
	</p>
	{#snippet actions()}
		<Button onclick={() => (deleteOpen = false)}>Cancel</Button>
		<form onsubmit={remove}>
			<Button variant="danger" disabled={change.pending}>Delete account</Button>
		</form>
	{/snippet}
</Dialog>

<style>
	.note {
		color: var(--ink-2);
	}

	.error {
		color: var(--ember);
	}

	.unit {
		color: var(--ink-3);
		font-weight: var(--weight-regular);
	}

	.limits {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
		gap: var(--space-4);
		align-items: end;
	}

	.limits.dialog {
		grid-template-columns: 1fr;
	}

	.modes {
		display: grid;
		gap: var(--space-2);
		border: 0;
		padding: 0;
		margin: 0 0 var(--space-4);
	}

	.mode {
		display: flex;
		gap: var(--space-2);
		align-items: baseline;
		font-weight: var(--weight-regular);
	}

	.invite {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: var(--space-4);
		align-items: end;
	}

	.new-invite .link {
		display: flex;
		gap: var(--space-2);
		align-items: center;
	}

	.new-invite input {
		flex: 1;
		min-width: 0;
		font-family: var(--font-mono, monospace);
	}

	@media (max-width: 719px) {
		.invite {
			grid-template-columns: 1fr;
		}
	}

	@media (max-width: 719px) {
		.limits {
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

	.email {
		display: block;
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
		color: var(--ink-3);
	}

	.tags {
		display: inline-flex;
		flex-wrap: wrap;
		gap: var(--space-1);
	}

	.number {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	.of {
		color: var(--ink-3);
	}

	td.actions {
		text-align: right;
		padding-block: var(--space-1);
	}
</style>
