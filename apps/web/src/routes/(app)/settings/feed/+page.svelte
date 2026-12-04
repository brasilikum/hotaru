<script lang="ts">
	import { resolve } from '$app/paths';
	import { Check, Copy, RefreshCw, Rss } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { dateTime } from '#lib/dates.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** Turning the feed on, a new URL, or off, through /api/v1/feeds/starred. */
	const feed = new Submission<{ feedUrl?: string; turnedOff?: boolean }>();
	const rotate = feed.handle(async () => ({ feedUrl: await api.rotateStarredFeed() }));
	const off = feed.handle(async () => {
		await api.disableStarredFeed();
		return { turnedOff: true };
	});
	const form = $derived(feed.result);
	const dates = dateSettings();
	const date = (d: Date | null) => (d ? dateTime(d, dates()) : 'Never');

	let confirmRotate = $state(false);
	let confirmOff = $state(false);
	let copied = $state(false);

	async function copy(value: string) {
		await navigator.clipboard.writeText(value);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}

	const starredHref = `${resolve('/(app)')}?show=starred`;
</script>

<svelte:head>
	<title>Starred feed · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Starred feed</h1>
		<p class="lede">
			Your starred items as a private Atom feed, for n8n and other feed readers. The secret in the
			URL is the only key: anyone with the URL can read the feed, so give it only to tools you
			trust.
		</p>
	</header>

	{#if form?.feedUrl}
		<Card aria-live="polite" class="created">
			<h2>Your feed URL</h2>
			<p class="note">Copy it now. It is shown only once; if you lose it, make a new one.</p>
			<div class="copy-row">
				<input readonly value={form.feedUrl} aria-label="Feed URL" />
				<Button onclick={() => copy(form.feedUrl!)}>
					{#snippet icon()}{#if copied}<Check />{:else}<Copy />{/if}{/snippet}
					{copied ? 'Copied' : 'Copy'}
				</Button>
			</div>
		</Card>
	{:else if form?.turnedOff}
		<p role="status">The feed is off. Its URL no longer works.</p>
	{/if}
	{#if feed.message}<p role="alert" class="error">{feed.message}</p>{/if}

	<Card>
		{#if data.feed}
			<h2>On</h2>
			<dl class="facts">
				<dt>URL</dt>
				<dd><code>…/feeds/starred/{data.feed.prefix}…</code></dd>
				<dt>Since</dt>
				<dd>{date(data.feed.createdAt)}</dd>
				<dt>Last read by a reader</dt>
				<dd>{date(data.feed.lastUsedAt)}</dd>
			</dl>
			<p class="note">
				The feed has your 50 most recently starred items. Each is dated when you starred it, so a
				reader sees an old article you star today as new.
			</p>
			<div class="actions">
				<Button onclick={() => (confirmRotate = true)}>
					{#snippet icon()}<RefreshCw />{/snippet}
					New URL
				</Button>
				<Button variant="ghost" onclick={() => (confirmOff = true)}>Turn off</Button>
			</div>
		{:else}
			<h2>Off</h2>
			<p class="note">
				Turn it on to get a URL for your
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved above, plus a query -->
				<a href={starredHref}>{data.starredCount.toLocaleString()} starred items</a>.
			</p>
			<form onsubmit={rotate}>
				<Button variant="primary" disabled={feed.pending}>
					{#snippet icon()}<Rss />{/snippet}
					Turn on
				</Button>
			</form>
		{/if}
	</Card>
</main>

<Dialog bind:open={confirmRotate} title="Make a new feed URL?">
	<p>The current URL stops working right away. Readers that use it need the new one.</p>
	{#snippet actions()}
		<Button onclick={() => (confirmRotate = false)}>Cancel</Button>
		<form
			onsubmit={(event) => {
				confirmRotate = false;
				rotate(event);
			}}
		>
			<Button variant="primary">New URL</Button>
		</form>
	{/snippet}
</Dialog>

<Dialog bind:open={confirmOff} title="Turn off the starred feed?">
	<p>The URL stops working right away. Your starred items stay.</p>
	{#snippet actions()}
		<Button onclick={() => (confirmOff = false)}>Cancel</Button>
		<form
			onsubmit={(event) => {
				confirmOff = false;
				off(event);
			}}
		>
			<Button variant="danger">Turn off</Button>
		</form>
	{/snippet}
</Dialog>

<style>
	.error {
		color: var(--ember);
	}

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
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	@media (max-width: 719px) {
		.copy-row {
			flex-direction: column;
			align-items: stretch;
		}

		.facts {
			grid-template-columns: 1fr;
			gap: 0;
		}

		.facts dd + dt {
			margin-top: var(--space-2);
		}
	}
</style>
