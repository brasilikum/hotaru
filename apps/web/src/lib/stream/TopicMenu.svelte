<!--
	@component
	"Topics" in the stream's lede (SI-552): opens a panel with the AI's topics over your keywords,
	the most items first, each with its biggest keywords. A topic or a keyword filters the stream
	and keeps the rest of the filters. Opening it groups the keywords first when they're due:
	never grouped, or new keywords waiting for a day. **Group again** asks anew. docs/topics.md
-->
<script lang="ts">
	import { HotaruApiError, type Topic, type TopicsStatus } from '@hotaru/sdk';
	import { ChevronDown, RefreshCw } from '@lucide/svelte';
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { api } from './stream.svelte.ts';

	type Props = {
		/** The topic the stream is filtered by, if any. */
		topicId: string | null;
		keywordId: string | null;
		/** The stream's address with this topic or keyword instead of the current one, resolved. */
		hrefFor: (filter: { topic?: string; keyword?: string }) => string;
	};

	let { topicId, keywordId, hrefFor }: Props = $props();

	/** Keywords shown under a topic; the rest are a "+12" that opens the topic. */
	const KEYWORDS_SHOWN = 6;

	let menu = $state<HTMLDetailsElement>();
	let topics = $state<Topic[] | null>(null);
	let status = $state<TopicsStatus | null>(null);
	let grouping = $state(false);
	let failure = $state<string | null>(null);

	const message = (e: unknown, fallback: string) =>
		e instanceof HotaruApiError ? (e.detail ?? e.message) : fallback;

	async function group(ifDue: boolean) {
		grouping = true;
		failure = null;
		try {
			const result = await api.groupTopics({ ifDue });
			topics = result.topics;
			status = result.status;
		} catch (e) {
			failure = message(e, 'Couldn’t group your keywords. Try again.');
		} finally {
			grouping = false;
		}
	}

	async function load() {
		failure = null;
		try {
			const result = await api.topics();
			topics = result.topics;
			status = result.status;
			// Without the right to use AI (SI-578), the topics there are stay, and nothing is grouped.
			if (result.status.due && !aiOff()) await group(true);
		} catch (e) {
			failure = message(e, 'Couldn’t load your topics. Try again.');
		}
	}

	function toggled() {
		if (menu?.open && !topics && !grouping) void load();
	}

	/** The menu closes on a click outside it and on Escape, like a native one. */
	$effect(() => {
		const current = menu;
		if (!current) return;
		const outside = (event: PointerEvent) => {
			if (current.open && !current.contains(event.target as Node)) current.open = false;
		};
		const escape = (event: KeyboardEvent) => {
			if (event.key !== 'Escape' || !current.open) return;
			event.stopPropagation();
			current.open = false;
			current.querySelector('summary')?.focus();
		};
		document.addEventListener('pointerdown', outside);
		current.addEventListener('keydown', escape);
		return () => {
			document.removeEventListener('pointerdown', outside);
			current.removeEventListener('keydown', escape);
		};
	});
</script>

<details class="topic-menu" bind:this={menu} ontoggle={toggled}>
	<summary class={['topic-toggle', { active: topicId }]} title="Browse by topic">
		Topics<ChevronDown aria-hidden="true" />
	</summary>
	<!-- eslint-disable svelte/no-navigation-without-resolve -- every link is resolved in hrefFor -->
	<div class="topic-panel">
		{#if grouping}
			<p class="note" role="status">Grouping your keywords into topics…</p>
		{/if}
		{#if failure}<p class="note failure" role="alert">{failure}</p>{/if}
		{#if topics?.length}
			<ul class="topics" aria-label="Topics, the most items first">
				<li>
					<a
						class="topic"
						href={hrefFor({})}
						aria-current={!topicId && !keywordId ? 'page' : undefined}>Every topic</a
					>
				</li>
				{#each topics as topic (topic.id)}
					<li>
						<a
							class="topic"
							href={hrefFor({ topic: topic.id })}
							aria-current={topicId === topic.id ? 'page' : undefined}
							>{topic.name}<span class="count">{topic.itemCount.toLocaleString()}</span></a
						>
						<span class="keywords">
							{#each topic.keywords.slice(0, KEYWORDS_SHOWN) as keyword (keyword.id)}
								<a
									class="keyword"
									href={hrefFor({ keyword: keyword.id })}
									aria-current={keywordId === keyword.id ? 'page' : undefined}
									title="{keyword.itemCount.toLocaleString()} items">{keyword.name}</a
								>
							{/each}
							{#if topic.keywords.length > KEYWORDS_SHOWN}
								<a class="keyword more" href={hrefFor({ topic: topic.id })}
									>+{topic.keywords.length - KEYWORDS_SHOWN}</a
								>
							{/if}
						</span>
					</li>
				{/each}
			</ul>
		{:else if topics && !grouping && !failure}
			<p class="note">
				No topics yet. Topics group your keywords, once at least 5 keywords are on your items.
			</p>
		{:else if !topics && !failure}
			<p class="note" role="status">Loading topics…</p>
		{/if}
		{#if topics && status}
			<div class="foot">
				<p class="note">
					{#if status.ungrouped}
						{status.ungrouped === 1
							? '1 keyword isn’t in a topic yet.'
							: `${status.ungrouped.toLocaleString()} keywords aren’t in a topic yet.`}
					{:else if status.groupedAt}
						The AI groups new keywords once a day, when you open Topics.
					{/if}
				</p>
				{#if !aiOff()}
					<Button variant="ghost" size="sm" loading={grouping} onclick={() => group(false)}>
						{#snippet icon()}<RefreshCw />{/snippet}
						Group again
					</Button>
				{/if}
			</div>
			{#if aiOff()}<AiOff lead="Grouping topics is off." />{/if}
		{/if}
	</div>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
</details>

<style>
	/* Inline-block, like the order's menu: an inline <details> breaks the line after it. */
	.topic-menu {
		display: inline-block;
		padding-top: 0;
		border-top: 0;
	}

	.topic-toggle {
		display: inline-flex;
		align-items: center;
		gap: 0.15em;
		min-height: 0;
		color: var(--ink-2);
		font-size: inherit;
		font-weight: inherit;
		text-decoration: underline;
		text-decoration-color: var(--line-strong);
		text-underline-offset: 0.2em;
		list-style: none;
		cursor: pointer;
		user-select: none;
	}

	.topic-toggle::-webkit-details-marker {
		display: none;
	}

	.topic-toggle:hover,
	.topic-menu[open] .topic-toggle,
	.topic-toggle.active {
		color: var(--ink);
	}

	.topic-toggle :global(svg) {
		width: 1em;
		height: 1em;
		transition: transform var(--duration-fast) var(--ease-out);
	}

	.topic-menu[open] .topic-toggle :global(svg) {
		transform: rotate(180deg);
	}

	@media (pointer: coarse) {
		.topic-toggle {
			position: relative;
		}

		/* A 44px target around the word. */
		.topic-toggle::after {
			content: '';
			position: absolute;
			inset: -12px -6px;
		}
	}

	/* Hangs from the header's left edge, like the order's panel. */
	.topic-panel {
		position: absolute;
		top: calc(100% - var(--space-2));
		left: 0;
		z-index: 1;
		display: grid;
		gap: var(--space-3);
		width: min(30rem, 100%);
		/* The header sticks, so the panel scrolls itself rather than run off a short screen. */
		max-height: min(36rem, calc(100dvh - var(--stream-sticky-bottom, 14rem) - var(--space-4)));
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: var(--space-4);
		background: var(--night-2);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-l);
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.topics {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.topics li {
		display: grid;
		gap: var(--space-1);
	}

	.topic {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: 2rem;
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-m);
		color: var(--ink);
		font-weight: var(--weight-medium);
		text-decoration: none;
	}

	.topic:hover,
	.topic[aria-current='page'] {
		background: var(--night-3);
	}

	.count {
		color: var(--ink-3);
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
	}

	.keywords {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		padding-inline: var(--space-2);
	}

	.keyword {
		padding: 0.125rem var(--space-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-full);
		color: var(--ink-2);
		font-size: var(--text-xs);
		text-decoration: none;
	}

	.keyword:hover,
	.keyword[aria-current='page'] {
		background: var(--night-3);
		color: var(--ink);
	}

	.more {
		color: var(--ink-3);
	}

	.note {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-xs);
	}

	.failure {
		color: var(--ember);
	}

	.foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding-top: var(--space-3);
		border-top: 1px solid var(--line);
	}
</style>
