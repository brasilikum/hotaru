<!--
	@component
	"Also covered by" (SI-540): the other sources that carry the item's story, which the stream shows
	as this one card. Closed, it is one small "+2 sources" in the card's foot; open, each source's
	title links to its item in Hotaru, where it can be split from the story. The story's timeline
	(SI-553) is linked at the end, and a story you follow says how many items joined since you last
	looked. docs/dedupe.md, docs/stories.md
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import type { StreamItem } from '@hotaru/sdk';
	import { History, Layers } from '@lucide/svelte';

	type Props = {
		members: StreamItem['alsoCoveredBy'];
		/** Open from the start, as in the reader. */
		open?: boolean;
		/** The story, for the link to its timeline (SI-553). */
		storyId?: string | null;
		/** Of a story you follow: its items that joined since you last looked. */
		newCount?: number;
	};

	let { members, open = false, storyId = null, newCount = 0 }: Props = $props();

	const label = $derived(
		`Also covered by ${members.length} other source${members.length === 1 ? '' : 's'}` +
			(newCount ? `, ${newCount} new since you last looked` : '')
	);
</script>

{#if members.length}
	<details class="story" {open}>
		<summary title={label}
			><Layers aria-hidden="true" /><span class="visually-hidden">{label}</span><span
				aria-hidden="true">+{members.length} source{members.length === 1 ? '' : 's'}</span
			>{#if newCount}<span class="new" aria-hidden="true">{newCount} new</span>{/if}</summary
		>
		<ul>
			{#each members as member (member.itemId)}
				<li>
					<span class="source">{member.sourceTitle}</span>
					<a href={resolve('/(app)/items/[id]', { id: member.itemId })}>{member.title}</a>
				</li>
			{/each}
			{#if storyId}
				<li class="timeline">
					<a href={resolve('/(app)/stories/[id]', { id: storyId })}
						><History aria-hidden="true" />Story timeline</a
					>
				</li>
			{/if}
		</ul>
	</details>
{/if}

<style>
	.story {
		position: relative;
		z-index: 1;
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	summary {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-height: var(--hit);
		cursor: pointer;
		list-style: none;
		font-weight: var(--weight-medium);
	}

	summary::-webkit-details-marker {
		display: none;
	}

	summary :global(svg) {
		width: 1em;
		height: 1em;
	}

	summary:hover {
		color: var(--ink);
	}

	ul {
		display: grid;
		gap: var(--space-2);
		margin: 0 0 var(--space-2);
		padding: 0;
		list-style: none;
	}

	li {
		display: grid;
		gap: 2px;
	}

	.source {
		font-size: var(--text-xs);
		color: var(--ink-3);
	}

	a {
		color: var(--ink);
		text-decoration: none;
	}

	a:hover {
		text-decoration: underline;
	}

	/* Updates of a story you follow: the one bright mark in the foot. */
	.new {
		margin-inline-start: var(--space-1);
		padding: 0 var(--space-1);
		border-radius: var(--radius-s);
		background: var(--firefly-soft);
		color: var(--firefly-line);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}

	.timeline a {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		color: var(--ink-2);
		font-weight: var(--weight-medium);
	}

	.timeline :global(svg) {
		width: 1em;
		height: 1em;
	}
</style>
