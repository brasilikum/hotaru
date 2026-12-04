<!--
	The popup: the feeds at the page's address, as the server finds them, each to follow with a
	name and tags. Opened from the icon or the shortcut for the tab, or by the context menu in a
	window of its own for a link (?url=).
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from 'wxt/browser';
	import FeedCard from '../../components/FeedCard.svelte';
	import { feedLinks, readPageLinks, type RawLink } from '../../lib/feed-links.ts';
	import { ask, type Feed } from '../../lib/messages.ts';
	import { loadSettings } from '../../lib/settings.ts';
	import { isWebUrl, samePage, urlParam } from '../../lib/target.ts';

	type View =
		| { kind: 'loading' }
		| { kind: 'setup' }
		| { kind: 'unsupported' }
		| { kind: 'error'; message: string }
		| { kind: 'feeds'; feeds: Feed[]; instance: string; page: string };

	let view = $state<View>({ kind: 'loading' });
	let suggestions = $state<string[]>([]);
	/** In a window of its own (the context menu), not attached to the toolbar. */
	const inWindow = urlParam(location.search) !== null;

	/** The page's <link rel="alternate"> elements, readable thanks to activeTab. */
	async function pageLinks(tabId: number): Promise<RawLink[]> {
		try {
			const [frame] = await browser.scripting.executeScript({
				target: { tabId },
				func: readPageLinks
			});
			return (frame?.result as RawLink[] | undefined) ?? [];
		} catch {
			// Pages the browser keeps from extensions: its own pages, the web store.
			return [];
		}
	}

	async function load() {
		view = { kind: 'loading' };
		const settings = await loadSettings();
		if (!settings.url || !settings.token) {
			view = { kind: 'setup' };
			return;
		}

		let page = urlParam(location.search);
		let links: string[] = [];
		if (!page) {
			const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
			if (!tab || !isWebUrl(tab.url)) {
				view = { kind: 'unsupported' };
				return;
			}
			page = tab.url;
			if (tab.id !== undefined) {
				const raw = await pageLinks(tab.id);
				links = feedLinks(raw);
				void ask({ type: 'pageLinks', links: raw, tabId: tab.id });
			}
		}

		const [found, tags] = await Promise.all([
			ask({ type: 'discover', url: page, links }),
			ask({ type: 'tags' })
		]);
		if (tags.ok) suggestions = tags.value;
		view = found.ok
			? { kind: 'feeds', feeds: found.value.feeds, instance: found.value.instance, page }
			: { kind: 'error', message: found.message };
	}

	function openSettings() {
		void browser.runtime.openOptionsPage();
		if (!inWindow) window.close();
	}

	onMount(load);
</script>

<main class={{ window: inWindow }}>
	<header>
		<h1>Follow in Hotaru</h1>
		<button class="settings" onclick={openSettings} aria-label="Settings" title="Settings">
			<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
				<path
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
				/>
			</svg>
		</button>
	</header>

	{#if view.kind === 'loading'}
		<p class="hint" role="status">Looking for feeds …</p>
	{:else if view.kind === 'setup'}
		<div class="empty">
			<p>Tell the extension where your Hotaru is and give it an API token.</p>
			<button class="primary" onclick={openSettings}>Set up</button>
		</div>
	{:else if view.kind === 'unsupported'}
		<p class="empty">This page has no address Hotaru can fetch. Open a website and try again.</p>
	{:else if view.kind === 'error'}
		<div class="empty">
			<p class="alert" role="alert">{view.message}</p>
			<button onclick={load}>Try again</button>
		</div>
	{:else}
		{@const { feeds, instance, page } = view}
		<p class="hint">
			{feeds.length === 1 ? 'One feed' : `${feeds.length} feeds`} at
			<span class="page" title={page}>{page.replace(/^https?:\/\//, '')}</span>
		</p>
		<ul>
			{#each feeds as feed (feed.url)}
				<li>
					<FeedCard
						{feed}
						{instance}
						{suggestions}
						open={feeds.length === 1}
						isPage={samePage(feed.url, page)}
					/>
				</li>
			{/each}
		</ul>
	{/if}
</main>

<style>
	main {
		display: grid;
		gap: var(--space-3);
		width: 380px;
		padding: var(--space-4);
	}

	main.window {
		width: auto;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
	}

	h1 {
		font-size: var(--text-md);
		font-weight: 700;
	}

	.settings {
		min-height: 2rem;
		padding: 0 var(--space-2);
		border-color: transparent;
		color: var(--ink-2);
	}

	.empty {
		display: grid;
		justify-items: start;
		gap: var(--space-3);
		color: var(--ink-2);
	}

	.page {
		color: var(--ink-2);
		overflow-wrap: anywhere;
	}

	ul {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}
</style>
