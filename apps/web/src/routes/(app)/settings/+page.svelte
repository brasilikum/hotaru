<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		ArrowDownUp,
		Bell,
		BookOpen,
		Bookmark,
		Brain,
		ChevronRight,
		CircleDollarSign,
		Cpu,
		Filter,
		Hash,
		KeyRound,
		Layers,
		LayoutDashboard,
		ListChecks,
		ListOrdered,
		LogOut,
		ScrollText,
		SlidersHorizontal,
		Sparkles,
		Star,
		Tags,
		UserRound,
		Users,
		VolumeX,
		Wrench,
		Zap
	} from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const groups = $derived([
		{
			// The rail links these on tablets and desktops; the phone tab bar has no room.
			id: 'pages',
			title: 'Pages',
			phoneOnly: true,
			items: [
				{
					href: resolve('/(app)/stories'),
					label: 'Stories',
					hint: 'News several sources report, and the stories you follow',
					icon: Layers
				},
				{
					href: resolve('/(app)/views'),
					label: 'Views',
					hint: 'What the agent showed you, pinned',
					icon: LayoutDashboard
				}
			]
		},
		{
			id: 'appearance',
			title: 'Display',
			items: [
				{
					href: resolve('/(app)/settings/appearance'),
					label: 'Appearance',
					hint: 'Theme, text size and motion',
					icon: SlidersHorizontal
				}
			]
		},
		{
			id: 'notifications',
			title: 'Notifications',
			items: [
				{
					href: resolve('/(app)/settings/notifications'),
					label: 'Notifications',
					hint: 'Push notifications and the app badge',
					icon: Bell
				}
			]
		},
		{
			id: 'stream',
			title: 'Stream',
			items: [
				{
					href: resolve('/(app)/settings/gate'),
					label: 'Gate',
					hint: 'Your interests, and what the AI filters out',
					icon: Filter
				},
				{
					href: resolve('/(app)/settings/filters'),
					label: 'Filters',
					hint: 'Mute words, and rules that hide items before the AI',
					icon: VolumeX
				},
				{
					href: resolve('/(app)/settings/rules'),
					label: 'Rules',
					hint: 'Mark new items read, star them or save them to Raindrop',
					icon: Zap
				},
				{
					href: resolve('/(app)/settings/ranking'),
					label: 'Ranking',
					hint: 'How For you orders your stream',
					icon: ListOrdered
				}
			]
		},
		{
			id: 'learning',
			title: 'Learning',
			items: [
				{
					href: resolve('/(app)/settings/keywords'),
					label: 'Keywords',
					hint: 'The topics of your items, and how much you care',
					icon: Hash
				},
				{
					href: resolve('/(app)/settings/labels'),
					label: 'Labels',
					hint: 'Your Signal, Facts and Hype against the AI’s',
					icon: Tags
				},
				{
					href: resolve('/(app)/settings/taste'),
					label: 'Taste',
					hint: 'What Hotaru learned from your votes and labels',
					icon: Sparkles
				}
			]
		},
		{
			id: 'ai',
			title: 'AI',
			items: [
				{
					href: resolve('/(app)/settings/summaries'),
					label: 'Summaries',
					hint: 'The language of AI summaries',
					icon: ScrollText
				},
				{
					href: resolve('/(app)/settings/checks'),
					label: 'Checks',
					hint: 'Your own questions about every item, as icons on the cards',
					icon: ListChecks
				},
				{
					href: resolve('/(app)/settings/executions'),
					label: 'Executions',
					hint: 'The AI pipeline’s work on each item',
					icon: Cpu
				},
				{
					href: resolve('/(app)/settings/costs'),
					label: 'Costs',
					hint: 'AI spend and your monthly budget',
					icon: CircleDollarSign
				}
			]
		},
		{
			id: 'agents',
			title: 'Agents and access',
			items: [
				{
					href: resolve('/(app)/settings/tools'),
					label: 'Tools',
					hint: 'What the agent can do, and every change it made',
					icon: Wrench
				},
				{
					href: resolve('/(app)/settings/tokens'),
					label: 'API tokens',
					hint: 'For the CLI, the TUI and agents',
					icon: KeyRound
				}
			]
		},
		{
			id: 'account',
			title: 'Account',
			items: [
				{
					href: resolve('/(app)/settings/account'),
					label: 'Account',
					hint: 'Your usage and limits, your data, deleting the account',
					icon: UserRound
				},
				// The admin screen (SI-563): only admins see it.
				...(data.user.role === 'admin'
					? [
							{
								href: resolve('/(app)/settings/accounts'),
								label: 'Accounts',
								hint: 'Everyone on this instance: usage, limits, suspending',
								icon: Users
							}
						]
					: [])
			]
		},
		{
			id: 'connections',
			title: 'Connections',
			items: [
				{
					href: resolve('/(app)/settings/import'),
					label: 'Import and export',
					hint: 'OPML in and out',
					icon: ArrowDownUp
				},
				{
					href: resolve('/(app)/settings/feed'),
					label: 'Starred feed',
					hint: 'Starred items for n8n and other readers',
					icon: Star
				},
				{
					href: resolve('/(app)/settings/raindrop'),
					label: 'Raindrop.io',
					hint: 'Save items to your bookmarks',
					icon: Bookmark
				},
				{
					href: resolve('/(app)/settings/readwise'),
					label: 'Readwise Reader',
					hint: 'Send long reads and videos on to read later',
					icon: BookOpen
				},
				{
					href: resolve('/(app)/settings/mymind'),
					label: 'MyMind',
					hint: 'Send what you save on to your mind',
					icon: Brain
				}
			]
		}
	]);
</script>

<svelte:head>
	<title>Settings · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Settings</h1>
		<p class="lede">Logged in as {data.user.username ?? data.user.name}.</p>
	</header>

	{#each groups as group (group.id)}
		<section class={['group', { 'phone-only': group.phoneOnly }]}>
			<h2 id="settings-{group.id}">{group.title}</h2>
			<ul class="list" aria-labelledby="settings-{group.id}">
				{#each group.items as item (item.href)}
					<li>
						<a href={item.href}>
							<item.icon aria-hidden="true" />
							<span class="text">
								<span class="label">{item.label}</span>
								<span class="hint">{item.hint}</span>
							</span>
							<ChevronRight aria-hidden="true" class="chevron" />
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/each}

	<form method="POST" action="/logout">
		<Button>
			{#snippet icon()}<LogOut />{/snippet}
			Log out
		</Button>
	</form>
</main>

<style>
	.group {
		display: grid;
		gap: var(--space-2);
	}

	h2 {
		padding-inline: var(--space-1);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--ink-3);
	}

	/* The rail links Stats and Stories from 720px up. */
	@media (min-width: 720px) {
		.phone-only {
			display: none;
		}
	}

	.list {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
		max-width: 36rem;
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
		overflow: hidden;
	}

	li + li {
		border-top: 1px solid var(--line);
	}

	a {
		display: flex;
		align-items: center;
		gap: var(--space-4);
		min-height: 64px;
		padding: var(--space-3) var(--space-4);
		text-decoration: none;
		transition: background-color var(--duration-fast) var(--ease-out);
	}

	a:hover {
		background: var(--night-3);
	}

	a :global(svg) {
		width: 20px;
		height: 20px;
		flex: none;
		color: var(--ink-2);
	}

	.text {
		display: grid;
		flex: 1;
	}

	.label {
		font-weight: var(--weight-medium);
	}

	.hint {
		font-size: var(--text-sm);
		color: var(--ink-3);
	}
</style>
