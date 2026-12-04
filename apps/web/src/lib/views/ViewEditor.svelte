<!--
	@component
	The form that edits a pinned view by hand (docs/views.md): its title, and what each card list
	finds (a keyword or words, a tag, a topic, the last N days, the order, score bounds, unread only,
	how many) and how many keywords a cloud shows. Blocks the agent picked or wrote (items by ID,
	stories, comparisons, tables, charts) stay as they are. The page previews the draft as it changes.
-->
<script lang="ts">
	import type { ViewSpec } from '@hotaru/sdk';
	import Card from '#lib/components/ui/Card.svelte';
	import { blockLabel, editable } from './edit.ts';

	type Props = {
		/** The view being edited, changed in place. */
		draft: ViewSpec;
		/** The reader's tags, topics and keywords, by name, to choose from. */
		tags: string[];
		topics: string[];
		keywords: string[];
	};

	let { draft = $bindable(), tags, topics, keywords }: Props = $props();

	const id = $props.id();
	const sorts = [
		{ value: 'foryou', label: 'For you' },
		{ value: 'newest', label: 'Newest' },
		{ value: 'signal', label: 'Most Signal' },
		{ value: 'facts', label: 'Most Facts' },
		{ value: 'hype', label: 'Least hype' }
	] as const;

	/** The names to choose from, the block's own included when it's gone (a renamed tag). */
	const options = (names: string[], current: string | undefined) =>
		current && !names.some((n) => n.toLowerCase() === current.toLowerCase())
			? [...names, current]
			: names;
</script>

<Card class="view-editor" aria-labelledby="{id}-heading">
	<h2 id="{id}-heading">Edit view</h2>
	<label class="title">
		Title
		<input bind:value={draft.title} maxlength={120} required autocomplete="off" />
	</label>

	{#each draft.blocks as block, n (n)}
		<fieldset class="block">
			<legend>{blockLabel(block, n)}</legend>
			{#if block.type === 'card_list' && editable(block)}
				<div class="fields">
					<label class="wide">
						<span>Heading <span class="optional">(optional)</span></span>
						<input bind:value={block.title} maxlength={120} autocomplete="off" />
					</label>
					<label class="wide">
						<span>About <span class="optional">(a keyword, or words to search for)</span></span>
						<input
							bind:value={block.about}
							maxlength={100}
							list="{id}-keywords"
							placeholder="Any"
							autocomplete="off"
						/>
					</label>
					<label>
						Tag
						<select bind:value={block.tag}>
							<option value={undefined}>Any</option>
							{#each options(tags, block.tag) as name (name)}<option value={name}>{name}</option
								>{/each}
						</select>
					</label>
					<label>
						Topic
						<select bind:value={block.topic}>
							<option value={undefined}>Any</option>
							{#each options(topics, block.topic) as name (name)}<option value={name}>{name}</option
								>{/each}
						</select>
					</label>
					<label>
						Last days
						<input
							type="number"
							bind:value={block.since_days}
							min={1}
							max={365}
							step={1}
							placeholder="Any time"
						/>
					</label>
					<label>
						Sort by
						<select bind:value={block.sort}>
							{#each sorts as sort (sort.value)}<option value={sort.value}>{sort.label}</option
								>{/each}
						</select>
					</label>
					<label>
						Signal at least
						<input
							type="number"
							bind:value={block.min_signal}
							min={0}
							max={100}
							step={1}
							placeholder="Any"
						/>
					</label>
					<label>
						Facts at least
						<input
							type="number"
							bind:value={block.min_facts}
							min={0}
							max={100}
							step={1}
							placeholder="Any"
						/>
					</label>
					<label>
						Hype at most
						<input
							type="number"
							bind:value={block.max_hype}
							min={0}
							max={100}
							step={1}
							placeholder="Any"
						/>
					</label>
					<label>
						Items
						<input type="number" bind:value={block.limit} min={1} max={20} step={1} />
					</label>
					<label class="check">
						<input type="checkbox" bind:checked={block.unread_only} />
						Unread only
					</label>
				</div>
			{:else if block.type === 'keyword_cloud'}
				<div class="fields">
					<label class="wide">
						<span>Heading <span class="optional">(optional)</span></span>
						<input bind:value={block.title} maxlength={120} autocomplete="off" />
					</label>
					<label>
						Keywords
						<input
							type="number"
							bind:value={block.limit}
							min={1}
							max={80}
							step={1}
							placeholder="40"
						/>
					</label>
				</div>
			{:else}
				<p class="note">The agent chose what this block shows; it can’t be changed here.</p>
			{/if}
		</fieldset>
	{/each}
	<datalist id="{id}-keywords">
		{#each keywords as name (name)}<option value={name}></option>{/each}
	</datalist>
	<p class="note">Scores run from 0 to 100. A bound leaves out items without scores.</p>
</Card>

<style>
	:global(.view-editor) {
		display: grid;
		gap: var(--space-4);
	}

	h2 {
		margin: 0;
	}

	label {
		display: grid;
		align-content: start;
		gap: var(--space-1);
		font-weight: var(--weight-medium);
	}

	label :is(input, select) {
		width: 100%;
		margin-top: 0;
	}

	.block {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: var(--space-3) 0 0;
		border: 0;
		border-top: 1px solid var(--line);
	}

	.block legend {
		float: left;
		width: 100%;
		margin-bottom: var(--space-2);
		padding: 0;
		font-weight: var(--weight-medium);
	}

	.fields {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
		gap: var(--space-3);
		clear: both;
	}

	.wide {
		grid-column: 1 / -1;
	}

	.check {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		align-self: end;
		min-height: var(--hit);
	}

	.check input {
		width: auto;
	}

	.note,
	.optional {
		margin: 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
	}
</style>
