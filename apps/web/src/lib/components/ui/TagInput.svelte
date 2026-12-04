<!--
	@component
	A tag field: chosen tags as chips, a text field, and suggestions from the user's tags as an
	ARIA combobox. Typing shows the tags that contain the text, those that start with it first.
	Arrow keys move through them; Enter takes the highlighted one, or the typed text. Comma and
	pasting "a, b, c" also add tags. Backspace in the empty field removes the last chip. Enter
	in the empty field is left alone, so the form submits.

	With `name`, a hidden input carries the tags comma-separated (typed text included), so the
	field works in a plain form post.
-->
<script lang="ts">
	import { X } from '@lucide/svelte';

	type Props = {
		/** The chosen tags. */
		tags?: string[];
		/** The user's tags to suggest, in the order to show them. */
		suggestions?: string[];
		label: string;
		/** Name of the hidden input that submits the tags with a form. */
		name?: string;
		/** The text field's id. */
		id?: string;
		placeholder?: string;
		/** Most tags allowed. */
		maxTags?: number;
		/** Longest tag allowed. */
		maxLength?: number;
		/** Show suggestions as soon as the field has focus, not only after typing. */
		openOnFocus?: boolean;
		/** Text under the field, linked to it as its description. */
		hint?: string;
	};

	let {
		tags = $bindable([]),
		suggestions = [],
		label,
		name,
		id,
		placeholder = 'Add a tag',
		maxTags = Infinity,
		maxLength = 60,
		openOnFocus = false,
		hint
	}: Props = $props();

	const uid = $props.id();
	const inputId = $derived(id ?? `${uid}-input`);
	const listId = `${uid}-list`;
	const hintId = `${uid}-hint`;
	const MAX_SHOWN = 8;

	let text = $state('');
	let open = $state(false);
	let active = $state(-1);
	let input = $state<HTMLInputElement>();

	const full = $derived(tags.length >= maxTags);
	const tidy = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, maxLength).trim();

	/** Suggestions that contain the typed text, ignoring case: prefix matches first. */
	const matches = $derived.by(() => {
		const typed = tidy(text).toLowerCase();
		const chosen = new Set(tags.map((t) => t.toLowerCase()));
		const free = suggestions.filter((s) => !chosen.has(s.toLowerCase()));
		if (!typed) return free.slice(0, MAX_SHOWN);
		const found = free.filter((s) => s.toLowerCase().includes(typed));
		const starts = found.filter((s) => s.toLowerCase().startsWith(typed));
		const inside = found.filter((s) => !s.toLowerCase().startsWith(typed));
		return [...starts, ...inside].slice(0, MAX_SHOWN);
	});
	const expanded = $derived(open && !full && matches.length > 0);

	/** What the form submits: the chips and anything still typed. */
	const submitted = $derived([...tags, ...text.split(',')].map(tidy).filter(Boolean).join(', '));

	/** Adds tags from text: several when separated by commas. A suggestion's spelling wins. */
	function add(value: string) {
		for (const part of value.split(',')) {
			const tag = tidy(part);
			if (!tag || tags.length >= maxTags) continue;
			const lower = tag.toLowerCase();
			if (tags.some((t) => t.toLowerCase() === lower)) continue;
			tags = [...tags, suggestions.find((s) => s.toLowerCase() === lower) ?? tag];
		}
		text = '';
		active = -1;
	}

	/** Adds whatever is still typed. Call before reading `tags` on submit. */
	export function commit() {
		if (text.trim()) add(text);
	}

	function remove(tag: string) {
		tags = tags.filter((t) => t !== tag);
		input?.focus();
	}

	function keydown(event: KeyboardEvent) {
		const count = matches.length;
		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				if (!expanded) {
					open = true;
					active = 0;
				} else active = (active + 1) % count;
				break;
			case 'ArrowUp':
				if (!expanded) return;
				event.preventDefault();
				active = active <= 0 ? count - 1 : active - 1;
				break;
			case 'Enter':
				if (expanded && active >= 0) {
					event.preventDefault();
					add(matches[active]!);
				} else if (text.trim()) {
					event.preventDefault();
					add(text);
				}
				// Empty: the form submits.
				break;
			case ',':
				event.preventDefault();
				add(text);
				break;
			case 'Backspace':
				if (!text && tags.length) tags = tags.slice(0, -1);
				break;
			case 'Escape':
				// Close the list first; a second Escape reaches the editor or dialog.
				if (expanded) {
					event.preventDefault();
					event.stopPropagation();
					open = false;
					active = -1;
				}
				break;
		}
	}

	function paste(event: ClipboardEvent) {
		const pasted = event.clipboardData?.getData('text') ?? '';
		if (!pasted.includes(',')) return;
		event.preventDefault();
		add(text + pasted);
	}
</script>

<div class="tag-input">
	<label for={inputId}>{label}</label>
	<!-- A click anywhere in the box focuses the field, as with a plain input. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="box" onclick={(event) => event.target === event.currentTarget && input?.focus()}>
		{#each tags as tag (tag)}
			<span class="chip">
				{tag}
				<button type="button" aria-label="Remove {tag}" onclick={() => remove(tag)}
					><X aria-hidden="true" /></button
				>
			</span>
		{/each}
		<input
			bind:this={input}
			bind:value={text}
			id={inputId}
			type="text"
			role="combobox"
			aria-expanded={expanded}
			aria-controls={listId}
			aria-autocomplete="list"
			aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
			aria-describedby={hint ? hintId : undefined}
			placeholder={full ? `At most ${maxTags} tags` : tags.length ? '' : placeholder}
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			maxlength={maxLength * 4}
			oninput={() => {
				open = true;
				active = -1;
			}}
			onfocus={() => (open = openOnFocus)}
			onblur={() => {
				commit();
				open = false;
			}}
			onkeydown={keydown}
			onpaste={paste}
		/>
	</div>
	<ul id={listId} role="listbox" aria-label="{label} suggestions" class="list" hidden={!expanded}>
		{#if expanded}
			{#each matches as match, i (match)}
				<!-- Options are picked with the keyboard through the combobox, or clicked. -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					id="{listId}-{i}"
					role="option"
					aria-selected={i === active}
					class:active={i === active}
					onmousedown={(event) => event.preventDefault()}
					onclick={() => {
						add(match);
						input?.focus();
					}}
				>
					{match}
				</li>
			{/each}
		{/if}
	</ul>
	{#if hint}<small id={hintId} class="hint">{hint}</small>{/if}
	{#if name}<input type="hidden" {name} value={submitted} />{/if}
</div>

<style>
	.tag-input {
		display: grid;
		gap: var(--space-1);
		min-width: 0;
	}

	.box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1);
		min-height: var(--hit);
		padding: var(--space-1) var(--space-2);
		background: var(--night-0);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-m);
		cursor: text;
		transition:
			border-color var(--duration-fast) var(--ease-out),
			box-shadow var(--duration-fast) var(--ease-out);
	}

	.box:hover {
		border-color: var(--line-hover);
	}

	.box:focus-within {
		border-color: var(--firefly-line);
		box-shadow: 0 0 0 3px var(--firefly-soft);
	}

	.box input {
		flex: 1;
		min-width: 8rem;
		min-height: calc(var(--hit) - 2 * var(--space-1) - 2px);
		margin: 0;
		padding: 0 var(--space-1);
		background: transparent;
		border: 0;
		box-shadow: none;
	}

	.box input:focus-visible {
		outline: none;
		box-shadow: none;
	}

	.chip {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		height: 1.9rem;
		padding-left: var(--space-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
		color: var(--ink);
		background: var(--night-3);
		border-radius: var(--radius-s);
	}

	.chip button {
		display: inline-grid;
		place-items: center;
		width: 1.9rem;
		height: 1.9rem;
		padding: 0;
		color: var(--ink-3);
		background: transparent;
		border: 0;
		border-radius: var(--radius-s);
		cursor: pointer;
	}

	.chip button:hover {
		color: var(--ink);
	}

	.chip :global(svg) {
		width: 14px;
		height: 14px;
	}

	.list {
		display: grid;
		margin: 0;
		padding: var(--space-1);
		list-style: none;
		background: var(--night-2);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-m);
	}

	.list[hidden] {
		display: none;
	}

	.list li {
		display: flex;
		align-items: center;
		min-height: 2.25rem;
		padding: 0 var(--space-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
		color: var(--ink-2);
		border-radius: var(--radius-s);
		cursor: pointer;
	}

	.list li:hover,
	.list li.active {
		color: var(--ink);
		background: var(--night-3);
	}

	.hint {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	@media (pointer: coarse) {
		.list li {
			min-height: var(--hit);
		}
	}
</style>
