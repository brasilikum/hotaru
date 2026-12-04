<!--
	@component
	Adding a source. A feed in two steps: find the feeds at an address (a feed, a blog, a YouTube
	channel, a GitHub repository), then follow one with an optional name and tags. The other
	types (SI-557) have a form each: a GitHub repository's releases, a JSON API with a field
	mapping, a web page without a feed read with a recipe (SI-556), and one link by hand. Everything goes through the API (SI-558) and updates in place.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { invalidateAll } from '$app/navigation';
	import { Plus, Search } from '@lucide/svelte';
	import type { DiscoverResponse } from '@hotaru/sdk';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Tag from '#lib/components/ui/Tag.svelte';
	import TagInput from '#lib/components/ui/TagInput.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { relativeTime } from '#lib/dates.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage } from '#lib/submit.svelte.ts';
	import { MAX_TAG_LENGTH, MAX_TAGS } from '#lib/tags.ts';
	import { clock } from '#lib/time.svelte.ts';
	import AddApi from './AddApi.svelte';
	import AddGithub from './AddGithub.svelte';
	import AddLink from './AddLink.svelte';
	import AddWeb from './AddWeb.svelte';

	type Feed = DiscoverResponse['feeds'][number];

	type Props = {
		/** The user's tags, as suggestions. */
		tags: string[];
		/** A source was followed: the page shows it in the list. */
		onfollowed?: (subscriptionId: string) => void;
	};

	let { tags, onfollowed }: Props = $props();
	const dates = dateSettings();

	/** What to add. Each has its own form; switching keeps what was typed in the others. */
	const KINDS = [
		{ id: 'feed', label: 'Feed or site' },
		{ id: 'github', label: 'GitHub releases' },
		{ id: 'web', label: 'Web page' },
		{ id: 'api', label: 'JSON API' },
		{ id: 'link', label: 'One link' }
	] as const;
	let kind = $state<(typeof KINDS)[number]['id']>('feed');

	const firstFree = (list: Feed[]) => list.find((f) => !f.subscriptionId)?.url ?? '';
	let address = $state('');
	/** The web page form's address: Find feeds hands a site without a feed over to it. */
	let pageAddress = $state('');
	/** The address Find feeds found no feed at: it can be followed as a web page. */
	let noFeedAt = $state('');
	/** The feeds found, until the user follows one or starts over. A failed follow keeps them. */
	let feeds = $state<Feed[]>([]);
	let chosen = $state('');
	let busy = $state<'discover' | 'follow' | null>(null);
	/** What went wrong with the last step. */
	let message = $state('');
	let followed = $state<{
		subscriptionId: string;
		title: string;
		created: boolean;
		newItems: number | null;
	} | null>(null);

	const chosenFeed = $derived(feeds.find((f) => f.url === chosen));
	const host = (url: string) => new URL(url).host.replace(/^www\./, '');

	let chosenTags = $state<string[]>([]);

	function reset() {
		feeds = [];
		chosen = '';
		chosenTags = [];
	}

	/** Step 1: the feeds at the address the user entered. A failure empties the list. */
	async function discover(event: SubmitEvent) {
		event.preventDefault();
		if (busy) return;
		const url = address.trim();
		message = '';
		followed = null;
		if (!url) {
			reset();
			message = 'Enter the address of a site or feed.';
			return;
		}
		busy = 'discover';
		noFeedAt = '';
		try {
			feeds = (await api.discover(url)).feeds;
			chosen = firstFree(feeds);
		} catch (e) {
			reset();
			message = apiMessage(e, 'Couldn’t look at that address. Try again.');
			noFeedAt = /^No feed found/.test(message) ? url : '';
		} finally {
			busy = null;
		}
	}

	/** Step 2: follow the feed the user picked. */
	async function follow(event: SubmitEvent) {
		event.preventDefault();
		if (busy) return;
		const data = new FormData(event.currentTarget as HTMLFormElement);
		const url = String(data.get('feed') ?? '').trim();
		message = '';
		followed = null;
		if (!url) {
			message = 'Pick a feed to follow.';
			return;
		}
		busy = 'follow';
		try {
			const result = await api.subscribe({
				url,
				title: String(data.get('title') ?? '').trim(),
				// "News, Tech , ,AI": the server cleans up the rest.
				tags: String(data.get('tags') ?? '').split(',')
			});
			followed = {
				subscriptionId: result.subscription.id,
				title: result.subscription.title,
				created: result.created,
				newItems: result.refresh?.newItems ?? null
			};
			address = '';
			reset();
			await invalidateAll();
			onfollowed?.(result.subscription.id);
		} catch (e) {
			message = apiMessage(e, 'Couldn’t follow that feed. Try again.');
		} finally {
			busy = null;
		}
	}

	const id = $props.id();
</script>

<Card aria-labelledby="{id}-title">
	<h2 id="{id}-title">Add a source</h2>

	<div class="kinds" role="radiogroup" aria-label="What to add">
		{#each KINDS as k (k.id)}
			<label class={['kind', { chosen: kind === k.id }]}>
				<input type="radio" name="{id}-kind" value={k.id} bind:group={kind} />
				{k.label}
			</label>
		{/each}
	</div>

	<div hidden={kind !== 'github'}><AddGithub {tags} {onfollowed} /></div>
	<div hidden={kind !== 'web'}><AddWeb {tags} bind:address={pageAddress} {onfollowed} /></div>
	<div hidden={kind !== 'api'}><AddApi {tags} {onfollowed} /></div>
	<div hidden={kind !== 'link'}><AddLink /></div>

	<div class="feed-kind" hidden={kind !== 'feed'}>
		<form class="find" onsubmit={discover}>
			<label class="address">
				Site or feed address
				<input
					name="url"
					bind:value={address}
					inputmode="url"
					autocomplete="url"
					autocapitalize="off"
					spellcheck="false"
					placeholder="example.com, a blog post, a feed URL"
					required
					aria-invalid={message ? 'true' : undefined}
					aria-describedby={message ? `${id}-error` : `${id}-hint`}
				/>
			</label>
			<Button variant={feeds.length ? 'secondary' : 'primary'} loading={busy === 'discover'}>
				{#snippet icon()}<Search />{/snippet}
				Find feeds
			</Button>
		</form>

		{#if message}
			<p role="alert" id="{id}-error">
				{message}
				{#if noFeedAt}
					<button
						type="button"
						class="link"
						onclick={() => {
							pageAddress = noFeedAt;
							kind = 'web';
						}}>Follow the page itself</button
					>
				{/if}
			</p>
		{:else if !feeds.length}
			<p class="hint" id="{id}-hint">
				Paste a site and Hotaru finds the feeds it links to, or paste the feed itself. A GitHub
				repository gives its releases.
			</p>
		{/if}

		{#if followed}
			<p role="status" class="followed">
				{#if followed.created}
					Following <strong>{followed.title}</strong>{followed.newItems
						? `, ${followed.newItems} items added to your stream`
						: ''}.
				{:else}
					You already follow <strong>{followed.title}</strong>.
				{/if}
				<a href={resolve('/(app)')}>Open the stream</a>
			</p>
		{/if}

		{#if feeds.length}
			<form class="follow" onsubmit={follow}>
				<fieldset>
					<legend>
						{feeds.length === 1 ? 'Feed' : `${feeds.length} feeds`} at {host(feeds[0]!.url)}
					</legend>
					<ul class="feeds">
						{#each feeds as feed (feed.url)}
							<li>
								<label class={['feed', { following: feed.subscriptionId }]}>
									<input
										type="radio"
										name="feed"
										value={feed.url}
										bind:group={chosen}
										disabled={!!feed.subscriptionId}
									/>
									<span class="feed-text">
										<span class="feed-title">
											{feed.title ?? host(feed.url)}
											{#if feed.subscriptionId}<Tag tone="quiet">Following</Tag>{/if}
											{#if feed.type === 'youtube'}<Tag>YouTube</Tag>{/if}
											{#if feed.type === 'github'}<Tag>GitHub releases</Tag>{/if}
										</span>
										<span class="feed-url">{feed.url}</span>
										<span class="feed-meta">
											{feed.itemCount === 1
												? '1 item'
												: `${feed.itemCount} items`}{feed.newestItemAt
												? `, newest ${relativeTime(feed.newestItemAt, clock.now, dates())}`
												: ''}
										</span>
									</span>
								</label>
							</li>
						{/each}
					</ul>
				</fieldset>

				{#if chosenFeed}
					<div class="details">
						<label>
							Name <span class="optional">(optional)</span>
							<input name="title" maxlength="300" placeholder={chosenFeed.title ?? host(chosen)} />
						</label>
						<TagInput
							label="Tags"
							name="tags"
							bind:tags={chosenTags}
							suggestions={tags}
							maxTags={MAX_TAGS}
							maxLength={MAX_TAG_LENGTH}
						/>
					</div>
					<div class="actions">
						<Button type="button" variant="ghost" onclick={reset}>Cancel</Button>
						<Button variant="primary" loading={busy === 'follow'}>
							{#snippet icon()}<Plus />{/snippet}
							Follow
						</Button>
					</div>
				{:else}
					<p class="hint">You already follow every feed here.</p>
					<div class="actions">
						<Button type="button" variant="ghost" onclick={reset}>Done</Button>
					</div>
				{/if}
			</form>
		{/if}
	</div>
</Card>

<style>
	.link {
		padding: 0;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}

	.kinds {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		padding: var(--space-1);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		width: fit-content;
		max-width: 100%;
	}

	.kind {
		display: inline-flex;
		align-items: center;
		min-height: 2.25rem;
		padding: 0 var(--space-3);
		border-radius: var(--radius-s);
		font-size: var(--text-sm);
		color: var(--ink-2);
		cursor: pointer;
		transition: background-color var(--duration-fast) var(--ease-out);
	}

	.kind:hover {
		background: var(--night-3);
	}

	.kind.chosen {
		background: var(--night-3);
		color: var(--ink);
		font-weight: var(--weight-medium);
	}

	.kind:has(input:focus-visible) {
		outline: 2px solid var(--firefly-line);
		outline-offset: 1px;
	}

	.kind input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}

	.feed-kind {
		display: grid;
		gap: var(--space-4);
	}

	.feed-kind[hidden] {
		display: none;
	}

	.find {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: var(--space-3);
		align-items: end;
	}

	.hint,
	.feed-meta,
	.optional {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.optional {
		font-weight: var(--weight-regular);
	}

	.followed {
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.followed strong {
		color: var(--ink);
		font-weight: var(--weight-medium);
	}

	.followed a {
		margin-left: var(--space-2);
	}

	.follow {
		display: grid;
		gap: var(--space-4);
		padding-top: var(--space-4);
		border-top: 1px solid var(--line);
	}

	fieldset {
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}

	legend {
		padding: 0;
		margin-bottom: var(--space-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--ink-2);
	}

	.feeds {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.feeds li + li {
		border-top: 1px solid var(--line);
	}

	.feed {
		display: flex;
		gap: var(--space-3);
		align-items: flex-start;
		min-height: var(--hit);
		padding: var(--space-3) var(--space-2);
		border-radius: var(--radius-m);
		cursor: pointer;
		transition: background-color var(--duration-fast) var(--ease-out);
	}

	.feed:hover:not(.following) {
		background: var(--night-3);
	}

	.feed.following {
		cursor: default;
	}

	.feed input {
		flex: none;
		width: 1.15rem;
		height: 1.15rem;
		margin: 0.15rem 0 0;
		accent-color: var(--firefly-line);
	}

	.feed-text {
		display: grid;
		gap: 2px;
		min-width: 0;
	}

	.feed-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-base);
		color: var(--ink);
	}

	.following .feed-title {
		color: var(--ink-2);
	}

	.feed-url {
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
		color: var(--ink-3);
		overflow-wrap: anywhere;
	}

	.details {
		display: grid;
		align-items: start;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-4);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	@media (max-width: 719px) {
		.find,
		.details {
			grid-template-columns: 1fr;
		}

		.actions {
			flex-direction: column-reverse;
		}

		.actions :global(.button) {
			width: 100%;
		}
	}
</style>
