<!--
	The settings: your Hotaru's address and an API token, kept in storage.local, and the opt-in
	count on every page. Each asks the browser for access to exactly what it needs, when you ask
	for it: the instance's host when you save or test, every site only for the badge.
-->
<script lang="ts">
	import type { MeResponse } from '@hotaru/sdk';
	import { onMount } from 'svelte';
	import { browser } from 'wxt/browser';
	import { tokensUrl } from '../../lib/hotaru.ts';
	import { ask } from '../../lib/messages.ts';
	import {
		ALL_SITES,
		hostPattern,
		instanceUrl,
		isInsecure,
		loadSettings,
		saveSettings
	} from '../../lib/settings.ts';

	let url = $state('');
	let token = $state('');
	let badge = $state(false);
	let loaded = $state(false);

	let busy = $state(false);
	let error = $state('');
	let notice = $state('');
	let connected = $state<MeResponse | null>(null);
	let badgeError = $state('');

	/** The address as it would be saved, or null while it isn't one. */
	const instance = $derived.by(() => {
		try {
			return instanceUrl(url);
		} catch {
			return null;
		}
	});

	onMount(async () => {
		const settings = await loadSettings();
		url = settings.url;
		token = settings.token;
		badge = settings.badge;
		loaded = true;
	});

	/**
	 * Asks for access to the instance. Called first thing in a click: Firefox only shows the
	 * prompt while the click is still being handled, so nothing may be awaited before it.
	 */
	function requestHost(): { instance: string; granted: Promise<boolean> } | null {
		error = '';
		notice = '';
		connected = null;
		try {
			const address = instanceUrl(url);
			return {
				instance: address,
				granted: browser.permissions.request({ origins: [hostPattern(address)] })
			};
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
			return null;
		}
	}

	const DENIED = 'The extension needs access to your Hotaru to talk to it. Allow it and try again.';

	async function test() {
		const asked = requestHost();
		if (!asked) return;
		busy = true;
		try {
			if (!(await asked.granted)) {
				error = DENIED;
				return;
			}
			const answer = await ask({ type: 'test', url: asked.instance, token });
			if (answer.ok) connected = answer.value;
			else error = answer.message;
		} finally {
			busy = false;
		}
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		const asked = requestHost();
		if (!asked) return;
		busy = true;
		try {
			if (!(await asked.granted)) {
				error = DENIED;
				return;
			}
			const saved = await saveSettings({ url: asked.instance, token: token.trim() });
			url = saved.url;
			token = saved.token;
			const answer = await ask({ type: 'test', url: saved.url, token: saved.token });
			if (answer.ok) {
				connected = answer.value;
				notice = 'Saved.';
			} else {
				error = `Saved, but the connection doesn’t work yet: ${answer.message}`;
			}
		} finally {
			busy = false;
		}
	}

	/** The badge on every page: asks for every site when turned on, gives it back when off. */
	async function toggleBadge(event: Event) {
		const on = (event.currentTarget as HTMLInputElement).checked;
		badgeError = '';
		if (on) {
			// First, while the click is being handled (see requestHost).
			const granted = browser.permissions.request({ origins: [ALL_SITES] });
			if (!(await granted)) {
				badge = false;
				badgeError = 'Without access to all sites the count shows only when you open the popup.';
				return;
			}
		}
		await saveSettings({ badge: on });
		const synced = await ask({ type: 'syncBadge' });
		if (!synced.ok) badgeError = synced.message;
		if (!on) {
			await browser.permissions.remove({ origins: [ALL_SITES] }).catch(() => false);
			// Giving all sites back may take the instance with it; say so rather than fail later.
			if (instance && !(await browser.permissions.contains({ origins: [hostPattern(instance)] }))) {
				badgeError = 'Save the settings again to give the extension access to your Hotaru.';
			}
		}
	}

	const SCOPES: Record<string, string> = {
		read: 'This token can only read. To follow feeds, make a “Read and follow feeds” token.',
		cron: 'This token can’t follow feeds. Make a “Read and follow feeds” token.'
	};
</script>

<main>
	<header>
		<h1>Hotaru</h1>
		<p class="lede">Find the feeds on a page and follow them in your Hotaru.</p>
	</header>

	{#if loaded}
		<form onsubmit={save}>
			<section aria-labelledby="server">
				<h2 id="server">Your Hotaru</h2>
				<label>
					Address
					<input
						bind:value={url}
						type="text"
						inputmode="url"
						placeholder="https://hotaru.example.com"
						autocomplete="url"
						spellcheck="false"
						required
					/>
				</label>
				{#if instance && isInsecure(instance)}
					<p class="warning">
						Over http the token travels unencrypted. Use https unless Hotaru runs on your network.
					</p>
				{/if}
				<label>
					API token
					<input
						bind:value={token}
						type="password"
						placeholder="hotaru_…"
						autocomplete="off"
						spellcheck="false"
						required
					/>
				</label>
				<p class="hint">
					Make one in Hotaru under
					{#if instance}<a href={tokensUrl(instance)} target="_blank" rel="noreferrer"
							>Settings → API tokens</a
						>{:else}Settings → API tokens{/if}. “Read and follow feeds” is all the extension needs.
					The token stays on this computer.
				</p>

				{#if error}<p class="alert" role="alert">{error}</p>{/if}
				{#if connected}
					<p class="success" role="status">
						{notice ? `${notice} ` : ''}Connected as {connected.user.name} ({connected.user.email}).
					</p>
					{#if connected.auth.scope && SCOPES[connected.auth.scope]}
						<p class="warning">{SCOPES[connected.auth.scope]}</p>
					{/if}
				{/if}

				<div class="actions">
					<button class="primary" disabled={busy}>Save</button>
					<button type="button" onclick={test} disabled={busy}>Test connection</button>
				</div>
			</section>
		</form>

		<section aria-labelledby="badge">
			<h2 id="badge">Feed count</h2>
			<label class="toggle">
				<input type="checkbox" bind:checked={badge} onchange={toggleBadge} />
				<span>Count the feeds of every page on the toolbar icon</span>
			</label>
			<p class="hint">
				This needs access to all sites, so the browser will ask. Without it, the extension reads a
				page only when you click its icon or press its shortcut, and the count shows then.
			</p>
			{#if badgeError}<p class="warning" role="status">{badgeError}</p>{/if}
		</section>
	{/if}
</main>

<style>
	main {
		display: grid;
		gap: var(--space-5);
		max-width: 34rem;
		margin: 0 auto;
		padding: var(--space-5) var(--space-4);
	}

	h1 {
		font-size: 1.35rem;
		font-weight: 700;
	}

	.lede {
		margin-top: var(--space-1);
		color: var(--ink-2);
	}

	section {
		display: grid;
		gap: var(--space-3);
		padding: var(--space-4);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--night-2);
	}

	h2 {
		font-size: var(--text-base);
		font-weight: 650;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	.warning {
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-s);
		background: var(--lantern-soft);
		color: var(--ink);
	}

	.toggle {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		color: var(--ink);
		font-size: var(--text-sm);
		font-weight: 500;
		cursor: pointer;
	}

	.toggle input {
		width: 1rem;
		min-height: 1rem;
		margin: 0.15rem 0 0;
		accent-color: var(--firefly);
	}
</style>
