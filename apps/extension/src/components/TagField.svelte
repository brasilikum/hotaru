<!--
	Tags as chips: type and press Enter or a comma to add one, Backspace in the empty field takes
	the last one back. Suggestions are your existing tags.
-->
<script lang="ts">
	interface Props {
		id: string;
		tags: string[];
		suggestions: readonly string[];
	}

	let { id, tags = $bindable(), suggestions }: Props = $props();

	let draft = $state('');
	const has = (name: string) => tags.some((t) => t.toLowerCase() === name.toLowerCase());
	const offered = $derived(suggestions.filter((name) => !has(name)));

	function add(raw: string) {
		const name = raw.trim().replace(/,+$/, '').trim();
		if (!name || has(name)) return;
		// Your spelling of an existing tag wins, so "news" joins "News".
		tags = [...tags, suggestions.find((s) => s.toLowerCase() === name.toLowerCase()) ?? name];
	}

	function remove(name: string) {
		tags = tags.filter((t) => t !== name);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' || event.key === ',') {
			if (!draft.trim()) return;
			event.preventDefault();
			add(draft);
			draft = '';
		} else if (event.key === 'Backspace' && !draft && tags.length) {
			tags = tags.slice(0, -1);
		}
	}

	/** A suggestion picked from the list arrives as the whole value. */
	function oninput() {
		if (offered.includes(draft)) {
			add(draft);
			draft = '';
		}
	}
</script>

<div class="field">
	{#each tags as tag (tag)}
		<span class="chip">
			{tag}
			<button type="button" aria-label="Remove tag {tag}" onclick={() => remove(tag)}>×</button>
		</span>
	{/each}
	<input
		{id}
		list="{id}-suggestions"
		placeholder={tags.length ? '' : 'News, Design …'}
		autocomplete="off"
		bind:value={draft}
		{onkeydown}
		{oninput}
		onblur={() => {
			add(draft);
			draft = '';
		}}
	/>
	<datalist id="{id}-suggestions">
		{#each offered as name (name)}<option value={name}></option>{/each}
	</datalist>
</div>

<style>
	.field {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1);
		min-height: 2.25rem;
		padding: 3px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-s);
		background: var(--night-2);
	}

	.field:hover {
		border-color: var(--line-hover);
	}

	.field:focus-within {
		outline: 2px solid var(--firefly-line);
		border-color: transparent;
	}

	input {
		flex: 1 1 6rem;
		width: auto;
		min-height: 1.75rem;
		padding: 0 var(--space-2);
		border: 0;
		background: transparent;
	}

	input:focus-visible {
		outline: none;
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding-left: var(--space-2);
		border-radius: var(--radius-full);
		background: var(--night-4);
		color: var(--ink);
		font-size: var(--text-xs);
		font-weight: 550;
	}

	.chip button {
		min-height: 1.5rem;
		padding: 0 var(--space-2);
		border: 0;
		border-radius: var(--radius-full);
		color: var(--ink-2);
		font-weight: 500;
	}
</style>
