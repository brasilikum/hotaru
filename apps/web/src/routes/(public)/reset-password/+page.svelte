<script lang="ts">
	import { resolve } from '$app/paths';
	import Button from '#lib/components/ui/Button.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Choose a new password · Hotaru</title>
</svelte:head>

<h1>Choose a new password</h1>
{#if data.invalid || !data.token}
	<p role="alert">This link is invalid or has expired.</p>
	<div class="links"><a href={resolve('/(public)/forgot-password')}>Request a new link</a></div>
{:else}
	{#if form?.message}<p role="alert">{form.message}</p>{/if}
	<form method="POST">
		<input type="hidden" name="token" value={data.token} />
		<label>
			New password (at least 12 characters)
			<input name="password" type="password" autocomplete="new-password" minlength="12" required />
		</label>
		<Button variant="primary">Set password</Button>
	</form>
{/if}
