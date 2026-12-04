<script lang="ts">
	import { resolve } from '$app/paths';
	import Button from '#lib/components/ui/Button.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Create an account · Hotaru</title>
</svelte:head>

<h1>Create an account</h1>
{#if form?.confirm}
	<p role="status">
		Almost there. We sent a link to <strong>{form.confirm}</strong>. Open it to confirm your email,
		then log in. The link works for 24 hours.
	</p>
{:else}
	{#if data.invite}<p role="status">You were invited to Hotaru.</p>{/if}
	{#if data.inviteGone}<p role="status">
			This invite has been used or has expired, but you can still create an account.
		</p>{/if}
	{#if form?.message}<p role="alert">{form.message}</p>{/if}

	<form method="POST">
		{#if data.invite}<input type="hidden" name="invite" value={data.invite.code} />{/if}
		<label>Name <input name="name" autocomplete="name" required value={form?.name ?? ''} /></label>
		<label>
			Username
			<input name="username" autocomplete="username" minlength="3" value={form?.username ?? ''} />
		</label>
		<label>
			Email <input
				name="email"
				type="email"
				autocomplete="email"
				required
				readonly={!!data.invite?.email}
				value={form?.email ?? data.invite?.email ?? ''}
			/>
		</label>
		<label>
			Password (at least 12 characters)
			<input name="password" type="password" autocomplete="new-password" minlength="12" required />
		</label>
		<Button variant="primary">Create account</Button>
	</form>
{/if}

<div class="links"><a href={resolve('/(public)/login')}>Log in instead</a></div>
