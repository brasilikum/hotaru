<script lang="ts">
	import { resolve } from '$app/paths';
	import Button from '#lib/components/ui/Button.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Reset your password · Hotaru</title>
</svelte:head>

<h1>Reset your password</h1>
{#if form?.sent}
	<p role="status">
		If an account with this email exists, a reset link is on its way.
		{#if !data.emailDelivers}This Hotaru doesn’t send email yet: the link is written to the server
			log, and the operator can pass it on.{/if}
	</p>
{:else}
	{#if form?.message}<p role="alert">{form.message}</p>{/if}
	<form method="POST">
		<label>
			Email <input
				name="email"
				type="email"
				autocomplete="email"
				required
				value={form?.email ?? ''}
			/>
		</label>
		<Button variant="primary">Send reset link</Button>
	</form>
{/if}

<div class="links"><a href={resolve('/(public)/login')}>Back to login</a></div>
