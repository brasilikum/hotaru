<!--
	@component
	The stream as a masonry wall (SI-552): images at their own shape in as many columns as fit
	(at least 14rem each). Each item goes into the shortest column when it first arrives and stays
	there, so a page loaded further down never moves the tiles above it. The columns are measured,
	not the tiles: no layout pass per image. When the width changes the number of columns, the
	items are laid out anew. docs/stream.md
-->
<script lang="ts">
	import type { StreamItem } from '@hotaru/sdk';
	import { untrack } from 'svelte';
	import MasonryTile from './MasonryTile.svelte';

	type Props = {
		items: StreamItem[];
		selected: number;
		label: string;
		/** The reader's address of an item, resolved. */
		hrefOf: (itemId: string) => string;
		onopen: (index: number, event: MouseEvent) => void;
		/** Read on scroll: the stream's action for an item's element. */
		track: (node: HTMLElement, itemId: string) => { destroy?: () => void } | void;
		/** The wall, for the stream to find tiles by their item id. */
		container?: HTMLElement;
	};

	let { items, selected, label, hrefOf, onopen, track, container = $bindable() }: Props = $props();

	const MIN_COLUMN_PX = 224;
	const GAP_PX = 12;

	let width = $state(0);
	const count = $derived(
		width ? Math.max(1, Math.floor((width + GAP_PX) / (MIN_COLUMN_PX + GAP_PX))) : 1
	);
	/** The item a tap raised the panel of (touch screens). */
	let revealed = $state<string | null>(null);

	let columnElements: HTMLElement[] = $state([]);
	/** Item → column, kept while the number of columns stays. Not state: read and written in one pass. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping inside one derived pass
	let placed = new Map<string, number>();
	let placedFor = 0;

	/** About how tall a tile is next to its width, before its image loads. */
	const guess = (item: StreamItem) => (item.imageUrl ? 0.95 : item.screenshot ? 0.8 : 0.55);

	const columns = $derived.by(() => {
		const n = count;
		// A copy, read here: the stream pushes pages onto the same array.
		const list = items.slice();
		return untrack(() => {
			// A new number of columns, or a reload that dropped most items: lay out anew. The columns
			// on screen then hold the old layout, so they aren't measured.
			const fresh = placedFor !== n || list.length < placed.size / 2;
			if (fresh) {
				placed = new Map();
				placedFor = n;
			}
			// What the columns hold now, in column widths; the tiles placed below add their guess.
			const columnWidth = Math.max(1, (width - GAP_PX * (n - 1)) / n);
			const heights = Array.from({ length: n }, (_, c) =>
				fresh ? 0 : (columnElements[c]?.offsetHeight ?? 0) / columnWidth
			);
			const measured = heights.some((h) => h > 0);
			const out: { item: StreamItem; index: number }[][] = Array.from({ length: n }, () => []);
			list.forEach((item, index) => {
				let column = placed.get(item.itemId);
				if (column === undefined || column >= n) {
					column = heights.indexOf(Math.min(...heights));
					placed.set(item.itemId, column);
					heights[column]! += guess(item);
				} else if (!measured) {
					heights[column]! += guess(item);
				}
				out[column]!.push({ item, index });
			});
			return out;
		});
	});

	// A tap elsewhere lowers a raised panel.
	$effect(() => {
		if (!revealed) return;
		const lower = (event: PointerEvent) => {
			if (!(event.target as Element).closest(`[data-item-id="${revealed}"]`)) revealed = null;
		};
		document.addEventListener('pointerdown', lower);
		return () => document.removeEventListener('pointerdown', lower);
	});
</script>

<div
	class="masonry"
	role="list"
	aria-label={label}
	bind:this={container}
	bind:clientWidth={width}
	style:--masonry-columns={count}
>
	{#each columns as column, c (c)}
		<div class="column" role="presentation" bind:this={columnElements[c]}>
			{#each column as { item, index } (item.itemId)}
				<div class="cell" role="listitem" use:track={item.itemId}>
					<MasonryTile
						{item}
						href={hrefOf(item.itemId)}
						selected={index === selected}
						revealed={revealed === item.itemId}
						onopen={(event) => onopen(index, event)}
						onreveal={() => (revealed = item.itemId)}
					/>
				</div>
			{/each}
		</div>
	{/each}
</div>

<style>
	.masonry {
		display: grid;
		grid-template-columns: repeat(var(--masonry-columns, 1), minmax(0, 1fr));
		gap: 0.75rem;
		align-items: start;
	}

	/* One track, never wider than the column, whatever a tile's content asks for. */
	.column {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.75rem;
		min-width: 0;
	}

	/* Off-screen tiles skip layout and paint, so hundreds of images scroll smoothly. Only their
	   height is stood in for: a stand-in width (16rem) would widen columns narrower than that, and
	   the tiles would spill over the gaps into the next column. */
	.cell {
		content-visibility: auto;
		contain-intrinsic-block-size: auto 16rem;
	}
</style>
