<!--
	The design system on one page: tokens and every base component in its states.
	Not in the navigation; linked from Appearance. Later screens are built from these parts.
-->
<script lang="ts">
	import { Plus, RefreshCw, Trash2 } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Slider from '#lib/components/ui/Slider.svelte';
	import Tag from '#lib/components/ui/Tag.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';

	const colors = [
		['night-0', 'Rail, inputs'],
		['night-1', 'Ground'],
		['night-2', 'Raised'],
		['night-3', 'Hover'],
		['night-4', 'Pressed'],
		['ink', 'Text'],
		['ink-2', 'Secondary'],
		['ink-3', 'Tertiary'],
		['firefly', 'Primary fill, knobs'],
		['firefly-line', 'Signal, focus, rings'],
		['lantern', 'Needs a look'],
		['ember', 'Danger, failure']
	];
	const sizes = ['2xl', 'xl', 'lg', 'md', 'base', 'sm', 'xs'];

	let dialogOpen = $state(false);
	let signal = $state(72);
	let digest = $state(true);
</script>

<svelte:head>
	<title>Design system · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Design system</h1>
		<p class="lede">
			A summer field, at dusk or at noon. One light, the firefly, marks Signal, the main action and
			focus. Everything else stays quiet. Switch between night and day in Appearance.
		</p>
	</header>

	<section class="block" aria-labelledby="colors">
		<h2 id="colors">Color</h2>
		<ul class="swatches">
			{#each colors as [token, use] (token)}
				<li>
					<span class="chip" style:background="var(--{token})"></span>
					<code>--{token}</code>
					<small>{use}</small>
				</li>
			{/each}
		</ul>
	</section>

	<section class="block" aria-labelledby="type">
		<h2 id="type">Type</h2>
		<div class="scale">
			{#each sizes as size (size)}
				<p style:font-size="var(--text-{size})">
					<code>{size}</code> Small signals of light in the dark
				</p>
			{/each}
		</div>
	</section>

	<section class="block" aria-labelledby="buttons">
		<h2 id="buttons">Buttons</h2>
		<div class="row">
			<Button variant="primary">
				{#snippet icon()}<Plus />{/snippet}
				Primary
			</Button>
			<Button>Secondary</Button>
			<Button variant="ghost">
				{#snippet icon()}<RefreshCw />{/snippet}
				Ghost
			</Button>
			<Button variant="danger">
				{#snippet icon()}<Trash2 />{/snippet}
				Danger
			</Button>
		</div>
		<div class="row">
			<Button variant="primary" loading>Saving</Button>
			<Button disabled>Disabled</Button>
			<Button size="sm">Small</Button>
			<Button variant="ghost" size="sm">Small ghost</Button>
		</div>
	</section>

	<section class="block" aria-labelledby="tags">
		<h2 id="tags">Tags</h2>
		<div class="row">
			<Tag tone="signal" dot>Signal 86</Tag>
			<Tag>Facts 64</Tag>
			<Tag tone="lantern" dot>Hype 71</Tag>
			<Tag tone="ember" dot>Dead</Tag>
			<Tag tone="quiet">Hibernating</Tag>
			<Tag>design</Tag>
			<Tag>ai</Tag>
		</div>
	</section>

	<section class="block" aria-labelledby="controls">
		<h2 id="controls">Controls</h2>
		<Card class="narrow">
			<Slider label="Minimum Signal" bind:value={signal} format={(v) => `${v}`} />
			<Toggle
				bind:checked={digest}
				label="Morning digest"
				hint="A short summary of the night's best items."
			/>
			<Toggle checked={false} disabled label="Disabled" />
			<label>
				Text field
				<input placeholder="Search your sources" />
			</label>
		</Card>
	</section>

	<section class="block" aria-labelledby="cards">
		<h2 id="cards">Cards</h2>
		<div class="cards">
			<Card element="article" interactive>
				<div class="row">
					<Tag tone="signal" dot>Signal 91</Tag>
					<small>Night Field Journal · 2 h</small>
				</div>
				<h3>Sample item: a card with a score, a source and a short summary</h3>
				<p class="muted">
					Cards hold one group of content each. Never put a card inside a card. This one is sample
					content, not a real item.
				</p>
			</Card>
			<Card element="article" interactive>
				<div class="row">
					<Tag tone="lantern" dot>Hype 78</Tag>
					<small>Example Weekly · 5 h</small>
				</div>
				<h3>A second sample: high Hype, so nothing glows</h3>
				<p class="muted">The firefly light is reserved for Signal. Hype gets the lantern.</p>
			</Card>
		</div>
	</section>

	<section class="block" aria-labelledby="dialog">
		<h2 id="dialog">Dialog</h2>
		<div class="row">
			<Button onclick={() => (dialogOpen = true)}>Open the dialog</Button>
		</div>
	</section>
</main>

<Dialog bind:open={dialogOpen} title="Unsubscribe from Example Weekly?">
	<p>Its items leave your stream. Starred items stay.</p>
	{#snippet actions()}
		<Button onclick={() => (dialogOpen = false)}>Cancel</Button>
		<Button variant="danger" onclick={() => (dialogOpen = false)}>Unsubscribe</Button>
	{/snippet}
</Dialog>

<style>
	.block {
		display: grid;
		gap: var(--space-4);
	}

	.swatches {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
		gap: var(--space-4);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.swatches li {
		display: grid;
		gap: var(--space-1);
	}

	.chip {
		height: 56px;
		border-radius: var(--radius-m);
		box-shadow: inset 0 0 0 1px var(--line-strong);
	}

	.swatches code {
		background: none;
		padding: 0;
		font-size: var(--text-xs);
	}

	.scale {
		display: grid;
		gap: var(--space-2);
	}

	.scale p {
		line-height: var(--leading-tight);
	}

	.scale code {
		display: inline-block;
		width: 3.5rem;
		background: none;
		padding: 0;
		font-size: var(--text-xs);
		color: var(--ink-3);
	}

	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3);
	}

	:global(.narrow) {
		max-width: 30rem;
	}

	.cards {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
		gap: var(--space-4);
	}

	.muted {
		color: var(--ink-2);
	}
</style>
