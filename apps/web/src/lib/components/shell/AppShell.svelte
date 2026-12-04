<!--
	@component
	The app shell: the dusk band on top, the navigation rail on the left (a tab bar at the
	bottom on phones), an optional agent panel next to the rail, and the page on the right.

	Widths: phones and iPad split view (< 720px) get the tab bar; iPad portrait and landscape
	get a compact rail; desktops (≥ 1280px) get the full rail with labels beside the icons. On
	both, the rail can collapse to its icons alone (`[`), each name in a tooltip; the device
	remembers it.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { Snippet } from 'svelte';
	import {
		ChartColumn,
		Layers,
		LayoutDashboard,
		LogOut,
		MessageCircle,
		PanelLeftClose,
		PanelLeftOpen,
		Rss,
		Search,
		Settings,
		Sparkle
	} from '@lucide/svelte';
	import { isTyping, shortcuts as pageShortcuts } from '#lib/shortcuts.svelte.ts';
	import Button from '../ui/Button.svelte';
	import Dialog from '../ui/Dialog.svelte';
	import DuskBand from './DuskBand.svelte';
	import Mark from './Mark.svelte';
	import UpdatePrompt from './UpdatePrompt.svelte';

	type Props = {
		userName: string;
		/** The agent panel (SI-547). Without it, the content takes the full width. */
		agent?: Snippet;
		/** Whether the agent panel is open: the rail's Agent button shows it. */
		agentOpen?: boolean;
		/** Opens or closes the agent panel (the Agent button, or `a`). Without it, no button. */
		onAgentToggle?: () => void;
		/** Whether the rail shows its icons alone (tablets and desktops; phones have the tab bar). */
		railCollapsed?: boolean;
		/** Collapses or expands the rail (its toggle, or `[`). Without it, no toggle. */
		onRailToggle?: () => void;
		children: Snippet;
	};

	let {
		userName,
		agent,
		agentOpen = false,
		onAgentToggle,
		railCollapsed = false,
		onRailToggle,
		children
	}: Props = $props();

	/** The collapsed rail names its items in tooltips; the full one shows the names already. */
	const tip = (label: string) => (railCollapsed ? label : undefined);

	// Reading first, then what Hotaru found for you, then the agent; Settings sits at the bottom.
	const primary = [
		{ href: resolve('/(app)'), label: 'Stream', icon: Sparkle, key: '1' },
		{ href: resolve('/(app)/search'), label: 'Search', icon: Search, key: '/' },
		{ href: resolve('/(app)/sources'), label: 'Sources', icon: Rss, key: '2' },
		// Your last 30 days in numbers (SI-555).
		{ href: resolve('/(app)/stats'), label: 'Stats', icon: ChartColumn, key: '3' }
	];
	const found = [
		// Stories several sources report, and the ones you follow (SI-553).
		{ href: resolve('/(app)/stories'), label: 'Stories', icon: Layers, key: '4' },
		// Views the agent showed that you pinned (SI-548).
		{ href: resolve('/(app)/views'), label: 'Views', icon: LayoutDashboard, key: '5' }
	];
	// The settings themselves are grouped on the Settings page; the rail links only to it.
	const settingsHome = {
		href: resolve('/(app)/settings'),
		label: 'Settings',
		icon: Settings,
		key: '6'
	};
	// The phone tab bar holds five; Stories and Views are reached from the Settings page there.
	const phoneless = new Set<string>([resolve('/(app)/stories'), resolve('/(app)/views')]);
	const tabs = [...primary, ...found, settingsHome].filter((item) => !phoneless.has(item.href));

	/** Single-key shortcuts, ignored while typing. `?` lists them. */
	const shortcuts = [...primary, ...found, settingsHome];
	let helpOpen = $state(false);

	function shortcut(event: KeyboardEvent) {
		if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
		if (isTyping(event.target) || document.querySelector('dialog[open]')) return;
		const own = pageShortcuts.page.find((item) => item.key === event.key);
		if (own && own.run(event) !== false) {
			event.preventDefault();
			return;
		}
		if (event.key === '?') {
			event.preventDefault();
			helpOpen = true;
			return;
		}
		if (event.key === 'a' && onAgentToggle) {
			event.preventDefault();
			onAgentToggle();
			return;
		}
		if (event.key === '[' && onRailToggle) {
			event.preventDefault();
			onRailToggle();
			return;
		}
		const target = shortcuts.find((item) => item.key === event.key);
		if (target) {
			event.preventDefault();
			goto(target.href);
		}
	}

	const home = resolve('/(app)');
	const path = $derived(page.url.pathname);
	const current = (href: string) => (href === home ? path === home : path.startsWith(href));
	/** The tab bar's Settings tab stays lit on every settings page. */
	const currentTab = (href: string) =>
		href === resolve('/(app)/settings') ? path.startsWith(href) : current(href);
</script>

<svelte:window onkeydown={shortcut} />

<div class={['shell', { 'with-agent': agent, 'rail-collapsed': railCollapsed && onRailToggle }]}>
	<DuskBand class="band">
		<div class="band-inner">
			<a class="home" href={home} aria-label="Hotaru, stream">
				<span class="mark-full"><Mark /></span>
				<span class="mark-compact"><Mark compact /></span>
			</a>
		</div>
	</DuskBand>

	<nav class="rail" id="rail" aria-label="Main">
		{#if onRailToggle}
			<button
				class="rail-toggle"
				aria-expanded={!railCollapsed}
				aria-keyshortcuts="["
				aria-controls="rail"
				title={tip('Expand sidebar')}
				onclick={onRailToggle}
			>
				{#if railCollapsed}
					<PanelLeftOpen aria-hidden="true" />
				{:else}
					<PanelLeftClose aria-hidden="true" />
				{/if}
				<span class="label">{railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}</span>
			</button>
		{/if}
		{#snippet link(item: (typeof primary)[number])}
			<li>
				<a
					href={item.href}
					aria-current={current(item.href) ? 'page' : undefined}
					aria-keyshortcuts={item.key}
					title={tip(item.label)}
				>
					<item.icon aria-hidden="true" />
					<span class="label">{item.label}</span>
				</a>
			</li>
		{/snippet}
		<ul>
			{#each primary as item (item.href)}
				{@render link(item)}
			{/each}
		</ul>
		<ul class="divided">
			{#each found as item (item.href)}
				{@render link(item)}
			{/each}
			{#if onAgentToggle}
				<li>
					<button
						class="agent-toggle"
						aria-pressed={agentOpen}
						aria-keyshortcuts="a"
						title={tip('Agent')}
						onclick={onAgentToggle}
					>
						<MessageCircle aria-hidden="true" />
						<span class="label">Agent</span>
					</button>
				</li>
			{/if}
		</ul>
		<ul class="divided">
			{@render link(settingsHome)}
		</ul>
		<form class="logout" method="POST" action="/logout">
			<button title={tip(`Log out ${userName}`)}>
				<LogOut aria-hidden="true" />
				<span class="label">Log out <span class="hide-compact"><b>{userName}</b></span></span>
			</button>
		</form>
	</nav>

	{#if agent}
		<aside class="agent" aria-label="Agent">{@render agent()}</aside>
	{/if}

	<div class="page">{@render children()}</div>

	<nav class="tabs" aria-label="Main">
		{#each tabs as item (item.href)}
			<a
				href={item.href}
				aria-current={currentTab(item.href) ? 'page' : undefined}
				aria-keyshortcuts={item.key}
			>
				<item.icon aria-hidden="true" />
				<span>{item.label}</span>
			</a>
		{/each}
	</nav>
	<!-- In the shell: it keeps clear of the rail and the tab bar. -->
	<UpdatePrompt />
</div>

<Dialog bind:open={helpOpen} title="Keyboard shortcuts">
	{#if pageShortcuts.page.length}
		<dl class="keys">
			{#each pageShortcuts.page as item (item.key)}
				<div>
					<dt><kbd>{item.key === ' ' ? 'Space' : item.key}</kbd></dt>
					<dd>{item.label}</dd>
				</div>
			{/each}
		</dl>
		<hr />
	{/if}
	<dl class="keys">
		{#each shortcuts as item (item.key)}
			<div>
				<dt><kbd>{item.key}</kbd></dt>
				<dd>{item.label}</dd>
			</div>
		{/each}
		{#if onAgentToggle}
			<div>
				<dt><kbd>a</kbd></dt>
				<dd>Agent, open or close</dd>
			</div>
		{/if}
		{#if onRailToggle}
			<div class="rail-key">
				<dt><kbd>[</kbd></dt>
				<dd>Sidebar, collapse or expand</dd>
			</div>
		{/if}
		<div>
			<dt><kbd>?</kbd></dt>
			<dd>This list</dd>
		</div>
	</dl>
	{#snippet actions()}
		<Button onclick={() => (helpOpen = false)}>Close</Button>
	{/snippet}
</Dialog>

<style>
	.shell {
		display: grid;
		grid-template-columns: var(--rail-width) auto minmax(0, 1fr);
		/* The band's own height: it grows by the notch's inset on phones, and the page starts under it. */
		grid-template-rows: calc(var(--band-height) + env(safe-area-inset-top)) 1fr;
		min-height: 100dvh;
	}

	.shell :global(.band) {
		grid-column: 1 / -1;
		position: sticky;
		top: 0;
		z-index: 20;
		height: calc(var(--band-height) + env(safe-area-inset-top));
		padding-top: env(safe-area-inset-top);
	}

	.band-inner {
		display: flex;
		align-items: center;
		height: 100%;
		padding-inline: max(var(--space-4), env(safe-area-inset-left)) var(--space-4);
		padding-bottom: 6px;
	}

	.home {
		display: inline-flex;
		align-items: center;
		min-height: var(--hit);
		padding-inline: var(--space-2);
		margin-inline: calc(var(--space-2) * -1);
		text-decoration: none;
		border-radius: var(--radius-m);
	}

	.mark-compact {
		display: none;
	}

	/* Rail. */

	.rail {
		grid-row: 2;
		grid-column: 1;
		position: sticky;
		top: calc(var(--band-height) + env(safe-area-inset-top));
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		height: calc(100dvh - var(--band-height) - env(safe-area-inset-top));
		padding: var(--space-4) var(--space-3) max(var(--space-4), env(safe-area-inset-bottom));
		padding-left: max(var(--space-3), env(safe-area-inset-left));
		overflow-y: auto;
		background: var(--night-1);
		border-right: 1px solid var(--line);
	}

	.rail ul {
		display: grid;
		gap: 2px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	/* A hairline between the rail's groups: reading, what Hotaru found, settings. */
	.divided {
		margin-top: var(--space-2);
		padding-top: var(--space-2);
		border-top: 1px solid var(--line);
	}

	.rail a,
	.rail .agent-toggle,
	.rail-toggle,
	.logout button {
		position: relative;
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		min-height: var(--hit);
		padding: 0 var(--space-3);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		text-align: left;
		text-decoration: none;
		color: var(--ink-2);
		background: transparent;
		border: 0;
		border-radius: var(--radius-m);
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-out),
			color var(--duration-fast) var(--ease-out);
	}

	.rail a :global(svg),
	.rail .agent-toggle :global(svg),
	.rail-toggle :global(svg),
	.logout :global(svg) {
		width: 20px;
		height: 20px;
		flex: none;
	}

	.rail a:hover,
	.rail .agent-toggle:hover,
	.rail-toggle:hover,
	.logout button:hover {
		color: var(--ink);
		background: var(--night-3);
	}

	.rail a[aria-current='page'],
	.rail .agent-toggle[aria-pressed='true'] {
		color: var(--ink);
		background: var(--night-3);
	}

	/* The current page is marked by ink and fill, not light: the firefly is reserved for Signal. */
	.rail a[aria-current='page'] :global(svg) {
		color: var(--ink);
	}

	.rail-toggle {
		margin-bottom: var(--space-2);
	}

	.rail-toggle:not(:hover) {
		color: var(--ink-3);
	}

	.logout {
		margin-top: auto;
		padding-top: var(--space-4);
		border-top: 1px solid var(--line);
	}

	.logout b {
		font-weight: var(--weight-medium);
		color: var(--ink);
	}

	.keys {
		grid-template-columns: 1fr;
		gap: var(--space-2);
	}

	.keys div {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.keys dd {
		font-size: var(--text-base);
		font-weight: var(--weight-regular);
		color: var(--ink);
	}

	kbd {
		display: inline-grid;
		place-items: center;
		min-width: 1.9rem;
		height: 1.9rem;
		padding: 0 var(--space-2);
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		color: var(--ink);
		background: var(--night-3);
		border: 1px solid var(--line-strong);
		border-bottom-width: 2px;
		border-radius: var(--radius-s);
	}

	/* Agent panel (SI-547). */

	.agent {
		grid-row: 2;
		grid-column: 2;
		position: sticky;
		top: calc(var(--band-height) + env(safe-area-inset-top));
		width: clamp(300px, 30vw, 420px);
		height: calc(100dvh - var(--band-height) - env(safe-area-inset-top));
		overflow-y: auto;
		background: var(--night-0);
		border-right: 1px solid var(--line);
	}

	/* The top padding leaves room under the reeds, so the first heading doesn't touch the grass. */
	.page {
		--page-top: calc(var(--space-7) + var(--space-3));
		grid-row: 2;
		grid-column: 3;
		min-width: 0;
		padding: var(--page-top) var(--space-6) var(--space-8);
		padding-right: max(var(--space-6), env(safe-area-inset-right));
	}

	.page > :global(main) {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-6);
		max-width: var(--content-max);
		margin-inline: auto;
	}

	/* Tab bar: phones and narrow split view only. */

	.tabs {
		display: none;
	}

	/* iPad: a compact rail, icons over short labels. */
	@media (min-width: 720px) and (max-width: 1279px) {
		.mark-full {
			display: none;
		}

		.mark-compact {
			display: inline-flex;
			width: calc(var(--rail-width) - 2 * var(--space-4));
			justify-content: center;
		}

		.rail {
			padding-inline: var(--space-2);
			align-items: stretch;
		}

		.rail a,
		.rail .agent-toggle,
		.rail-toggle,
		.logout button {
			flex-direction: column;
			justify-content: center;
			gap: 4px;
			min-height: 60px;
			padding: var(--space-2) 2px;
			font-size: 0.6875rem;
			line-height: 1.15;
			text-align: center;
		}

		.hide-compact {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip: rect(0, 0, 0, 0);
			white-space: nowrap;
		}

		.page {
			--page-top: calc(var(--space-6) + var(--space-3));
			padding: var(--page-top) var(--space-5) var(--space-7);
		}

		/* With the agent open on an iPad, the panel narrows; how it collapses is decided in SI-547. */
		.with-agent .agent {
			width: clamp(280px, 38vw, 360px);
		}
	}

	/*
		The collapsed rail, tablets and desktops: icons alone in square cells, their names in
		tooltips and still read aloud. The Settings label turns into a hairline.
	*/
	@media (min-width: 720px) {
		.rail-collapsed {
			--rail-width: 68px;
		}

		.rail-collapsed .mark-full {
			display: none;
		}

		.rail-collapsed .mark-compact {
			display: inline-flex;
			width: auto;
		}

		.rail-collapsed .rail {
			padding-inline: var(--space-2);
			align-items: stretch;
		}

		.rail-collapsed .rail a,
		.rail-collapsed .rail .agent-toggle,
		.rail-collapsed .rail-toggle,
		.rail-collapsed .logout button {
			flex-direction: row;
			justify-content: center;
			gap: 0;
			min-height: var(--hit);
			padding: 0;
		}

		.rail-collapsed .label {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip: rect(0, 0, 0, 0);
			white-space: nowrap;
		}
	}

	@media (max-width: 719px) {
		.shell {
			grid-template-columns: minmax(0, 1fr);
		}

		/* Phones have the tab bar, and no rail to collapse. */
		.keys .rail-key {
			display: none;
		}

		.rail {
			display: none;
		}

		.agent {
			display: none;
		}

		/* The tab bar floats over the page: the end of every page stays clear of it, with the
		   desktop's own breathing room (space-7) above the bar and the home indicator. */
		.page {
			grid-column: 1 / -1;
			--page-top: calc(var(--space-6) + var(--space-3));
			padding: var(--page-top) max(var(--space-4), env(safe-area-inset-right))
				calc(var(--tab-bar-height) + env(safe-area-inset-bottom) + var(--space-7))
				max(var(--space-4), env(safe-area-inset-left));
		}

		.tabs {
			position: fixed;
			inset: auto 0 0 0;
			z-index: 20;
			display: grid;
			grid-auto-flow: column;
			grid-auto-columns: 1fr;
			padding-bottom: env(safe-area-inset-bottom);
			background: var(--glass);
			backdrop-filter: blur(14px) saturate(1.2);
			border-top: 1px solid var(--line);
		}

		.tabs a {
			display: flex;
			flex-direction: column;
			align-items: center;
			justify-content: center;
			gap: 3px;
			/* The tile is the tap target, and the lit tile covers the icon and the label.
			   With its margin and the hairline it makes --tab-bar-height: change both together. */
			min-height: 56px;
			margin: 4px 3px;
			font-size: 0.6875rem;
			font-weight: var(--weight-medium);
			text-decoration: none;
			color: var(--ink-3);
			border-radius: var(--radius-m);
			-webkit-tap-highlight-color: transparent;
			transition:
				background-color var(--duration-fast) var(--ease-out),
				color var(--duration-fast) var(--ease-out);
		}

		.tabs a :global(svg) {
			width: 22px;
			height: 22px;
		}

		.tabs a:active {
			background: var(--night-2);
		}

		.tabs a[aria-current='page'] {
			color: var(--ink);
			background: var(--night-3);
		}
	}
</style>
