<!--
	A story's timeline (SI-553): every item of the story from the sources you follow, oldest first
	and by day, with the first report marked, and the sources that carry it. Follow the story, and
	items that join it later are marked new here and in the stream until you look again.
	docs/stories.md
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { Bell, BellOff } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { fullDate, shortDate } from '#lib/dates.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// svelte-ignore state_referenced_locally
	let story = $state(data.story);
	let busy = $state(false);
	let error = $state<string | null>(null);
	const settings = dateSettings();

	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

	/** The day an item was published, in the time zone dates are shown in. */
	const dayKey = (date: string) =>
		new Intl.DateTimeFormat('en-CA', {
			timeZone: settings().timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		}).format(new Date(date));

	const time = (date: string) =>
		new Date(date).toLocaleTimeString(settings().locale, {
			timeZone: settings().timeZone,
			hour: '2-digit',
			minute: '2-digit'
		});

	/** The entries by day, oldest first. */
	const days = $derived.by(() => {
		const groups: { key: string; entries: typeof story.entries }[] = [];
		for (const entry of story.entries) {
			const key = dayKey(entry.publishedAt);
			const last = groups.at(-1);
			if (last?.key === key) last.entries.push(entry);
			else groups.push({ key, entries: [entry] });
		}
		return groups;
	});

	const matchNote = { url: 'Same link', jev: 'Same story', fallback: 'Same story' } as const;

	// Looking at the story makes its updates so far no longer new. Done here, not in the load,
	// which also runs when a link to this page is only hovered. The marks stay for this visit.
	onMount(() => {
		if (story.following) void api.updateStory(story.storyId, { seen: true }).catch(() => {});
	});

	async function toggleFollow() {
		const following = !story.following;
		busy = true;
		try {
			await api.updateStory(story.storyId, { following });
			story.following = following;
			story.followedAt = following ? new Date().toISOString() : null;
			if (!following) for (const entry of story.entries) entry.isNew = false;
			error = null;
		} catch {
			error = following ? 'Couldn’t follow the story. Try again.' : 'Couldn’t unfollow. Try again.';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head>
	<title>{story.title} · Stories · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<p class="kicker"><a href={resolve('/(app)/stories')}>Stories</a></p>
		<h1>{story.title}</h1>
		<p class="lede">
			{plural(story.entries.length, 'item')} from {plural(story.sources.length, 'source')} · started
			{shortDate(story.startedAt, settings())}
		</p>
		<div class="follow">
			<Button
				variant={story.following ? 'secondary' : 'primary'}
				size="sm"
				loading={busy}
				aria-pressed={story.following}
				onclick={toggleFollow}
			>
				{#snippet icon()}{#if story.following}<BellOff />{:else}<Bell />{/if}{/snippet}
				{story.following ? 'Unfollow' : 'Follow story'}
			</Button>
			<p class="note" role="status">
				{#if story.following}
					{story.newCount
						? `${plural(story.newCount, 'new item')} since you last looked.`
						: 'You follow this story. New coverage is marked in the stream.'}
				{:else}
					Follow it to see new coverage marked in the stream.
				{/if}
			</p>
		</div>
		{#if error}<p role="alert" class="error">{error}</p>{/if}
	</header>

	<section aria-labelledby="timeline-heading">
		<h2 id="timeline-heading">Timeline</h2>
		<ol class="days">
			{#each days as day (day.key)}
				<li>
					<h3>{shortDate(day.entries[0]!.publishedAt, settings())}</h3>
					<ol class="entries">
						{#each day.entries as entry (entry.itemId)}
							<li class={['entry', { read: entry.readAt, new: entry.isNew }]}>
								<p class="meta">
									<time datetime={entry.publishedAt} title={fullDate(entry.publishedAt, settings())}
										>{time(entry.publishedAt)}</time
									>
									<span aria-hidden="true">·</span>
									<span class="source">{entry.sourceTitle}</span>
									{#if entry.first}
										<span class="tag first">First report</span>
									{:else if entry.match}
										<span class="match">{matchNote[entry.match]}</span>
									{/if}
									{#if entry.isNew}<span class="tag fresh">New</span>{/if}
								</p>
								<a class="title" href={resolve('/(app)/items/[id]', { id: entry.itemId })}
									>{entry.title}</a
								>
								{#if entry.summary}<p class="summary">{entry.summary}</p>{/if}
							</li>
						{/each}
					</ol>
				</li>
			{/each}
		</ol>
	</section>

	<section aria-labelledby="sources-heading">
		<h2 id="sources-heading">Coverage by source</h2>
		<ul class="sources">
			{#each story.sources as source (source.sourceId)}
				<li>
					<span class="source-title">{source.sourceTitle}</span>
					<span class="note">
						{plural(source.items, 'item')} · first {shortDate(source.firstAt, settings())}
					</span>
				</li>
			{/each}
		</ul>
	</section>
</main>

<style>
	main {
		display: grid;
		gap: var(--space-4);
	}

	.kicker {
		margin: 0;
		font-size: var(--text-sm);
	}

	.kicker a {
		color: var(--ink-3);
		text-decoration: none;
	}

	.kicker a:hover {
		color: var(--ink);
	}

	h1 {
		margin: 0;
	}

	.follow {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		align-items: center;
	}

	.note {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.error {
		margin: 0;
		color: var(--ember);
	}

	section {
		display: grid;
		gap: var(--space-3);
		margin-top: var(--space-4);
	}

	h2 {
		margin: 0;
	}

	h3 {
		margin: 0 0 var(--space-2);
		color: var(--ink-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	ol,
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.days {
		display: grid;
		gap: var(--space-5);
	}

	/* A line down the day's items, with a dot at each. */
	.entries {
		display: grid;
		gap: var(--space-4);
		padding-inline-start: var(--space-4);
		border-inline-start: 1px solid var(--line-strong);
	}

	.entry {
		position: relative;
		display: grid;
		gap: var(--space-1);
		max-width: var(--measure);
	}

	.entry::before {
		position: absolute;
		top: 0.45em;
		left: calc(-1 * var(--space-4) - 4px);
		width: 7px;
		height: 7px;
		border-radius: var(--radius-full);
		background: var(--ink-3);
		content: '';
	}

	.entry.new::before {
		background: var(--firefly);
		box-shadow:
			var(--lit-edge),
			0 0 0 3px var(--firefly-soft);
	}

	.meta {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-2);
		align-items: center;
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.source {
		color: var(--ink-2);
	}

	.tag {
		padding: 0 var(--space-1);
		border-radius: var(--radius-s);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}

	.first {
		background: var(--night-3);
		color: var(--ink);
	}

	.fresh {
		background: var(--firefly-soft);
		color: var(--firefly-line);
	}

	.match {
		font-size: var(--text-xs);
	}

	.title {
		color: var(--ink);
		font-weight: var(--weight-medium);
		text-decoration: none;
	}

	.title:hover {
		text-decoration: underline;
	}

	.read .title {
		color: var(--ink-2);
	}

	.summary {
		margin: 0;
		color: var(--ink-2);
		font-size: var(--text-sm);
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.sources {
		display: grid;
		gap: var(--space-2);
	}

	.sources li {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-3);
		align-items: baseline;
	}
</style>
