<!--
	One feed in the popup: its name, how many items and when the last one came, and either a form
	to follow it (name and tags) or, when you follow it already, a link to it in Hotaru.
-->
<script lang="ts">
	import { feedFacts, feedName } from '../lib/format.ts';
	import { subscriptionUrl } from '../lib/hotaru.ts';
	import { ask, type Feed } from '../lib/messages.ts';
	import TagField from './TagField.svelte';

	interface Props {
		feed: Feed;
		instance: string;
		suggestions: readonly string[];
		/** Show the form at once: the only feed, or a feed you opened. */
		open?: boolean;
		/** This feed is the page itself (a raw feed file). */
		isPage?: boolean;
	}

	let { feed, instance, suggestions, open = false, isPage = false }: Props = $props();

	const facts = $derived(feedFacts(feed));
	const id = $derived(`feed-${feed.url.replace(/[^a-z0-9]+/gi, '-')}`);

	let expanded = $state(false);
	const showForm = $derived(open || expanded);
	let title = $state('');
	let tags = $state<string[]>([]);
	let busy = $state(false);
	let error = $state('');
	/** Set once followed here. */
	let followed = $state<{ subscriptionId: string; created: boolean } | null>(null);
	const subscriptionId = $derived(followed?.subscriptionId ?? feed.subscriptionId);

	async function follow(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		error = '';
		const answer = await ask({ type: 'subscribe', url: feed.url, title, tags });
		busy = false;
		if (!answer.ok) {
			error = answer.message;
			return;
		}
		followed = { subscriptionId: answer.value.subscription.id, created: answer.value.created };
	}
</script>

<article class={{ following: !!subscriptionId }} aria-labelledby="{id}-name">
	<header>
		<h2 id="{id}-name">{feedName(feed)}</h2>
		<p class="facts">
			{#if isPage}<span class="page">This page</span> ·{/if}
			{facts.summary} ·
			<span class={{ quiet: facts.quiet }}>{facts.last}</span>
		</p>
		<p class="url" title={feed.url}>{feed.url}</p>
	</header>

	{#if subscriptionId}
		<p class="status" role="status">
			<span class="tag">Following</span>
			{#if followed && !followed.created}<span class="hint">You followed it already.</span>{/if}
			<a href={subscriptionUrl(instance, subscriptionId)} target="_blank" rel="noreferrer"
				>Open in Hotaru</a
			>
		</p>
	{:else if showForm}
		<form onsubmit={follow}>
			<label>
				Name
				<input bind:value={title} placeholder={feedName(feed)} maxlength="300" />
			</label>
			<div class="tags">
				<label for="{id}-tags">Tags</label>
				<TagField id="{id}-tags" bind:tags {suggestions} />
			</div>
			{#if error}<p class="alert" role="alert">{error}</p>{/if}
			<button class="primary" disabled={busy}>{busy ? 'Following …' : 'Follow'}</button>
		</form>
	{:else}
		<button onclick={() => (expanded = true)} aria-label="Follow {feedName(feed)} …"
			>Follow …</button
		>
	{/if}
</article>

<style>
	article {
		display: grid;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--night-2);
	}

	header {
		display: grid;
		gap: 2px;
		min-width: 0;
	}

	h2 {
		font-size: var(--text-base);
		font-weight: 650;
		line-height: 1.3;
		overflow-wrap: anywhere;
	}

	.facts {
		color: var(--ink-2);
		font-size: var(--text-xs);
	}

	.quiet {
		color: var(--lantern);
	}

	.page {
		color: var(--firefly-line);
		font-weight: 600;
	}

	.url {
		overflow: hidden;
		color: var(--ink-3);
		font-size: var(--text-xs);
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	form {
		display: grid;
		gap: var(--space-3);
	}

	.tags {
		display: grid;
		gap: var(--space-1);
	}

	.status {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-3);
	}

	.tag {
		padding: 1px var(--space-2);
		border-radius: var(--radius-full);
		background: var(--firefly-soft);
		color: var(--firefly-line);
		font-size: var(--text-xs);
		font-weight: 600;
	}

	.status a {
		margin-left: auto;
		font-weight: 600;
	}

	article > button {
		justify-self: start;
	}
</style>
