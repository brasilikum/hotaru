<script lang="ts">
	import { resolve } from '$app/paths';
	import Button from '#lib/components/ui/Button.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Log in · Hotaru</title>
</svelte:head>

<h1>Log in</h1>
{#if data.passwordReset}<p role="status">
		Your password was changed. Log in with the new one.
	</p>{/if}
{#if data.emailVerified}<p role="status">Your email is confirmed. Log in to start.</p>{/if}
{#if form?.message}<p role="alert">{form.message}</p>{/if}

<form method="POST">
	<label>
		Email or username
		<!-- defaultValue, not value: hydration must not clear what was typed before it ran. -->
		<input
			name="identifier"
			autocomplete="username"
			required
			defaultValue={form?.identifier ?? ''}
		/>
	</label>
	<label>
		Password
		<input name="password" type="password" autocomplete="current-password" required />
	</label>
	<Button variant="primary">Log in</Button>
</form>

<div class="links">
	<a href={resolve('/(public)/forgot-password')}>Forgot your password?</a>
	{#if data.registrationOpen}<a href={resolve('/(public)/register')}>Create an account</a>{/if}
</div>
