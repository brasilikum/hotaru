<!--
	Stories (SI-553): the stories you follow, those with new coverage first, and the week's stories
	of two sources or more by the day they started, the most covered first. docs/stories.md
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import type { StorySummary } from '@hotaru/sdk';
	import { Layers } from '@lucide/svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const overview = $derived(data.overview);
	const settings = dateSettings();

	const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
	/** "Sunday, Nov 15" from a local date (YYYY-MM-DD); the date is already the user’s. */
	const day = (date: string) =>
		new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
			weekday: 'long',
			month: 'short',
			day: 'numeric',
			timeZone: 'UTC'
		});
</script>

<svelte:head>
	<title>Stories · Hotaru</title>
</svelte:head>

{#snippet storyRow(story: StorySummary)}
	<li class={['story', { fresh: story.newCount }]}>
		<a class="title" href={resolve('/(app)/stories/[id]', { id: story.storyId })}>{story.title}</a>
		<p class="meta">
			<span>{plural(story.sourceCount, 'source')}</span>
			{#if story.size > story.sourceCount}<span>{plural(story.size, 'item')}</span>{/if}
			{#if story.unread}<span>{story.unread} unread</span>{/if}
			<span>since {shortDate(story.startedAt, settings(), false)}</span>
			{#if story.newCount}<span class="new">{story.newCount} new</span>{/if}
			{#if story.following && !story.newCount}<span class="following">Following</span>{/if}
		</p>
	</li>
{/snippet}

<main>
	<header class="page-head">
		<h1>Stories</h1>
		<p class="lede">
			News that several of your sources report. Open a story for its timeline, and follow it to see
			new coverage marked in the stream. Days are counted in {overview.timeZone}.
		</p>
	</header>

	<section aria-labelledby="followed-heading">
		<h2 id="followed-heading">Following</h2>
		{#if overview.followed.length}
			<ul class="stories">
				{#each overview.followed as story (story.storyId)}{@render storyRow(story)}{/each}
			</ul>
		{:else}
			<p class="note">You follow no stories yet. Follow one from its timeline.</p>
		{/if}
	</section>

	<section aria-labelledby="week-heading">
		<h2 id="week-heading">This week</h2>
		{#each overview.days as { date, stories } (date)}
			<div class="day">
				<h3>{day(date)}</h3>
				<ul class="stories">
					{#each stories as story (story.storyId)}{@render storyRow(story)}{/each}
				</ul>
			</div>
		{:else}
			<div class="empty">
				<Layers aria-hidden="true" />
				<p>No story was reported by two of your sources this week.</p>
			</div>
		{/each}
	</section>
</main>

<style>
	main {
		display: grid;
		gap: var(--space-4);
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

	.day {
		display: grid;
	}

	.note {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.stories {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.story {
		display: grid;
		gap: 2px;
		max-width: var(--measure);
	}

	.title {
		color: var(--ink);
		font-weight: var(--weight-medium);
		text-decoration: none;
	}

	.title:hover {
		text-decoration: underline;
	}

	.meta {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1) var(--space-3);
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.new {
		padding: 0 var(--space-1);
		border-radius: var(--radius-s);
		background: var(--firefly-soft);
		color: var(--firefly-line);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}

	.following {
		color: var(--ink-2);
	}

	.empty {
		display: flex;
		gap: var(--space-3);
		align-items: center;
		color: var(--ink-3);
	}

	.empty p {
		margin: 0;
	}
</style>
