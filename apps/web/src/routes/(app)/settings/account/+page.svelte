<script lang="ts">
	import { Download, KeyRound, Trash2 } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import { usd } from '#lib/money.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { FormProblem, Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const usage = $derived(data.usage);
	const MB = 1024 * 1024;
	const megabytes = (bytes: number) =>
		`${(bytes / MB).toLocaleString('en-US', { maximumFractionDigits: 1 })} MB`;

	/** The export, as a file to save: everything the API's /me/export answers. */
	const download = new Submission();
	async function exportData() {
		await download.run(
			async () => {
				const data = await api.exportAccount();
				const blob = new Blob([JSON.stringify(data, null, '\t')], { type: 'application/json' });
				const link = document.createElement('a');
				link.href = URL.createObjectURL(blob);
				link.download = `hotaru-export-${data.exportedAt.slice(0, 10)}.json`;
				link.click();
				URL.revokeObjectURL(link.href);
				return true as const;
			},
			{ reload: false }
		);
	}

	/** Changing the password (SI-579): the other sessions end, this one goes on. */
	const passwordChange = new Submission();
	const changePassword = passwordChange.handle(async (fields, form) => {
		const newPassword = String(fields.get('newPassword') ?? '');
		if (newPassword !== String(fields.get('confirmPassword') ?? ''))
			throw new FormProblem('The new passwords don’t match.');
		await api.changePassword({
			currentPassword: String(fields.get('currentPassword') ?? ''),
			newPassword
		});
		form.reset();
		return true as const;
	});

	let confirmOpen = $state(false);
	const removal = new Submission();
	const remove = removal.handle(async (fields) => {
		await api.deleteAccount({ password: String(fields.get('password') ?? '') });
		// The session went with the account: a full load lands on the login page.
		window.location.assign('/login');
		return true as const;
	});
</script>

<svelte:head>
	<title>Account · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Account</h1>
		<p class="lede">What your account uses, your password, your data, and deleting the account.</p>
	</header>

	<Card>
		<h2>Usage</h2>
		<dl class="usage">
			<dt>Sources you follow</dt>
			<dd>
				{usage.sources.toLocaleString('en-US')}{#if usage.limits}
					of {usage.limits.maxSources.toLocaleString('en-US')}{/if}
			</dd>
			<dt>Text kept only for you</dt>
			<dd>
				{megabytes(usage.storageBytes)}{#if usage.limits}
					of {usage.limits.maxStorageMb} MB{/if}
			</dd>
			<dt>Highest monthly AI budget</dt>
			<dd>{usage.limits ? usd(usage.limits.maxAiBudgetUsd) : 'No limit'}</dd>
		</dl>
		<p class="note">
			{#if usage.limits}
				The text counts the sources nobody else here follows, and your links. Full texts go after 90
				days. An admin can change your limits.
			{:else}
				You’re an admin: your account has no limits.
			{/if}
		</p>
	</Card>

	<Card>
		<h2>Password</h2>
		<form class="password" onsubmit={changePassword}>
			<label>
				Current password
				<input
					name="currentPassword"
					type="password"
					autocomplete="current-password"
					required
					aria-invalid={passwordChange.message ? 'true' : undefined}
				/>
			</label>
			<label>
				New password
				<input
					name="newPassword"
					type="password"
					autocomplete="new-password"
					minlength="12"
					maxlength="128"
					required
					aria-describedby="password-hint"
				/>
			</label>
			<label>
				Confirm new password
				<input
					name="confirmPassword"
					type="password"
					autocomplete="new-password"
					minlength="12"
					maxlength="128"
					required
				/>
			</label>
			<p id="password-hint" class="note">
				At least 12 characters. Changing it signs you out everywhere else; this browser stays logged
				in.
			</p>
			{#if passwordChange.message}
				<p role="alert" class="error">{passwordChange.message}</p>
			{:else if passwordChange.saved}
				<p role="status" class="success">Password changed. Your other sessions are signed out.</p>
			{/if}
			<Button type="submit" disabled={passwordChange.pending}>
				{#snippet icon()}<KeyRound />{/snippet}
				{passwordChange.pending ? 'Changing…' : 'Change password'}
			</Button>
		</form>
	</Card>

	<Card>
		<h2>Your data</h2>
		<p class="note">
			One JSON file with everything Hotaru keeps for you: the sources you follow, your items and
			what you did with them, keywords, rules, views, your chat. Tokens and connections come without
			their secrets. For your sources alone, use OPML under Import and export.
		</p>
		<Button onclick={exportData} disabled={download.pending}>
			{#snippet icon()}<Download />{/snippet}
			{download.pending ? 'Preparing…' : 'Download my data'}
		</Button>
		{#if download.message}<p role="alert" class="error">{download.message}</p>{/if}
	</Card>

	<Card class="danger-zone">
		<h2>Delete account</h2>
		<p class="note">
			Deletes your account and everything it owns, at once: your subscriptions, items, keywords,
			rules, tokens and connections. Sources nobody else follows go too. This can’t be undone.
		</p>
		<Button variant="danger" onclick={() => (confirmOpen = true)}>
			{#snippet icon()}<Trash2 />{/snippet}
			Delete account…
		</Button>
	</Card>
</main>

<Dialog bind:open={confirmOpen} title="Delete your account?">
	<form id="delete-account" class="confirm" onsubmit={remove}>
		<p>
			Everything goes at once and can’t be brought back. Download your data first if you want it.
		</p>
		<label>
			Your password
			<input
				name="password"
				type="password"
				autocomplete="current-password"
				required
				aria-invalid={removal.message ? 'true' : undefined}
			/>
		</label>
		{#if removal.message}<p role="alert" class="error">{removal.message}</p>{/if}
	</form>
	{#snippet actions()}
		<Button onclick={() => (confirmOpen = false)}>Cancel</Button>
		<Button variant="danger" type="submit" form="delete-account" disabled={removal.pending}>
			Delete account
		</Button>
	{/snippet}
</Dialog>

<style>
	.usage {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: var(--space-2) var(--space-6);
		margin: 0;
	}

	dt {
		color: var(--ink-2);
	}

	dd {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}

	.note {
		color: var(--ink-2);
	}

	.error {
		color: var(--ember);
	}

	.success {
		color: var(--ink-2);
	}

	.password {
		display: grid;
		gap: var(--space-4);
	}

	.confirm {
		display: grid;
		gap: var(--space-4);
	}

	:global(.danger-zone) {
		border-color: color-mix(in srgb, var(--ember) 35%, transparent);
	}

	@media (max-width: 479px) {
		.usage {
			grid-template-columns: 1fr;
		}

		dd {
			margin-bottom: var(--space-2);
		}
	}
</style>
