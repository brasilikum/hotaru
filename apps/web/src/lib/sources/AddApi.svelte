<!--
	@component
	Following a JSON API (SI-557): its address and a field mapping in JSONPath. **Preview** shows
	the first items the mapping finds, so it can be fixed before following.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { invalidateAll } from '$app/navigation';
	import { Eye, Plus } from '@lucide/svelte';
	import type { ApiMapping, SourcePreviewResponse } from '@hotaru/sdk';
	import Button from '#lib/components/ui/Button.svelte';
	import TagInput from '#lib/components/ui/TagInput.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { relativeTime } from '#lib/dates.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { apiMessage } from '#lib/submit.svelte.ts';
	import { MAX_TAG_LENGTH, MAX_TAGS } from '#lib/tags.ts';
	import { clock } from '#lib/time.svelte.ts';

	type Props = {
		tags: string[];
		onfollowed?: (subscriptionId: string) => void;
	};

	let { tags, onfollowed }: Props = $props();
	const dates = dateSettings();

	type Field = keyof ApiMapping['fields'];
	const MAIN: Array<{ field: Field; label: string; placeholder: string }> = [
		{ field: 'title', label: 'Title', placeholder: '$.title' },
		{ field: 'url', label: 'Link', placeholder: '$.url' },
		{ field: 'date', label: 'Date', placeholder: '$.published_at' },
		{ field: 'id', label: 'ID', placeholder: '$.id' }
	];
	const MORE: Array<{ field: Field; label: string; placeholder: string }> = [
		{ field: 'summary', label: 'Summary', placeholder: '$.description' },
		{ field: 'content', label: 'Content', placeholder: '$.body' },
		{ field: 'author', label: 'Author', placeholder: '$.author.name' },
		{ field: 'image', label: 'Image', placeholder: '$.image' }
	];

	let address = $state('');
	let itemsPath = $state('');
	let fields = $state<Record<Field, string>>({
		id: '',
		title: '',
		url: '',
		content: '',
		summary: '',
		date: '',
		author: '',
		image: ''
	});
	let name = $state('');
	let chosenTags = $state<string[]>([]);
	let busy = $state<'preview' | 'follow' | null>(null);
	let message = $state('');
	let preview = $state<SourcePreviewResponse | null>(null);
	let followed = $state<{ title: string; created: boolean; newItems: number | null } | null>(null);

	const mapping = (): ApiMapping => ({
		items: itemsPath.trim() || undefined,
		fields: Object.fromEntries(
			Object.entries(fields)
				.map(([key, value]) => [key, value.trim()])
				.filter(([, value]) => value)
		)
	});

	function check(): boolean {
		message = '';
		followed = null;
		if (!address.trim()) message = 'Enter the API’s address.';
		else if (!fields.title.trim() && !fields.url.trim())
			message = 'Map at least the title or the link of an item.';
		return !message;
	}

	async function showPreview() {
		if (busy || !check()) return;
		busy = 'preview';
		try {
			preview = await api.previewSource({ url: address.trim(), mapping: mapping() });
		} catch (e) {
			preview = null;
			message = apiMessage(e, 'Couldn’t read that API. Try again.');
		} finally {
			busy = null;
		}
	}

	async function follow(event: SubmitEvent) {
		event.preventDefault();
		if (busy || !check()) return;
		busy = 'follow';
		try {
			const result = await api.subscribe({
				url: address.trim(),
				mapping: mapping(),
				title: name.trim(),
				tags: chosenTags
			});
			followed = {
				title: result.subscription.title,
				created: result.created,
				newItems: result.refresh?.newItems ?? null
			};
			preview = null;
			await invalidateAll();
			onfollowed?.(result.subscription.id);
		} catch (e) {
			message = apiMessage(e, 'Couldn’t follow that API. Try again.');
		} finally {
			busy = null;
		}
	}

	const id = $props.id();
</script>

<form class="add" onsubmit={follow}>
	<label>
		API address
		<input
			bind:value={address}
			inputmode="url"
			autocapitalize="off"
			spellcheck="false"
			placeholder="https://api.example.com/v1/posts"
			required
			aria-describedby="{id}-hint"
		/>
	</label>

	<fieldset>
		<legend>Field mapping <span class="optional">(JSONPath)</span></legend>
		<p class="hint" id="{id}-hint">
			Where the list of items is in the answer, then which field of an item is which, such as
			<code>$.data.posts</code> and <code>$.title</code>. Names, <code>['odd key']</code>,
			<code>[0]</code> and <code>[*]</code> work. A title or a link is needed.
		</p>
		<div class="grid">
			<label class="wide">
				Items
				<input
					bind:value={itemsPath}
					autocapitalize="off"
					spellcheck="false"
					placeholder="$ (the answer is the list)"
				/>
			</label>
			{#each MAIN as f (f.field)}
				<label>
					{f.label}
					<input
						bind:value={fields[f.field]}
						autocapitalize="off"
						spellcheck="false"
						placeholder={f.placeholder}
					/>
				</label>
			{/each}
		</div>
		<details>
			<summary>More fields</summary>
			<div class="grid">
				{#each MORE as f (f.field)}
					<label>
						{f.label}
						<input
							bind:value={fields[f.field]}
							autocapitalize="off"
							spellcheck="false"
							placeholder={f.placeholder}
						/>
					</label>
				{/each}
			</div>
		</details>
	</fieldset>

	{#if message}<p role="alert">{message}</p>{/if}

	{#if preview}
		<section class="preview" aria-label="Preview">
			<h3>
				{preview.itemCount === 1 ? '1 item' : `${preview.itemCount} items`}{preview.subscriptionId
					? ' · you follow this already'
					: ''}
			</h3>
			{#if preview.items.length}
				<ul>
					{#each preview.items as item, i (i)}
						<li>
							<span class="item-title">{item.title}</span>
							<span class="item-meta">
								{relativeTime(item.publishedAt, clock.now, dates())}{item.url
									? ` · ${item.url}`
									: ' · no link'}
							</span>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="hint">The list is empty right now.</p>
			{/if}
		</section>
	{/if}

	<div class="grid">
		<label>
			Name <span class="optional">(optional)</span>
			<input bind:value={name} maxlength="300" placeholder="The API’s host" />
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

	{#if followed}
		<p role="status" class="done">
			{#if followed.created}
				Following <strong>{followed.title}</strong>{followed.newItems
					? `, ${followed.newItems} items added to your stream`
					: ''}.
			{:else}
				You already follow <strong>{followed.title}</strong> with this mapping.
			{/if}
			<a href={resolve('/(app)')}>Open the stream</a>
		</p>
	{/if}

	<div class="actions">
		<Button type="button" variant="secondary" loading={busy === 'preview'} onclick={showPreview}>
			{#snippet icon()}<Eye />{/snippet}
			Preview
		</Button>
		<Button variant="primary" loading={busy === 'follow'}>
			{#snippet icon()}<Plus />{/snippet}
			Follow
		</Button>
	</div>
</form>

<style>
	.add {
		display: grid;
		gap: var(--space-4);
	}

	fieldset {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}

	legend {
		padding: 0;
		margin-bottom: var(--space-1);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--ink-2);
	}

	.grid {
		display: grid;
		align-items: start;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-4);
	}

	.grid .wide {
		grid-column: 1 / -1;
	}

	details .grid {
		margin-top: var(--space-3);
	}

	summary {
		cursor: pointer;
		font-size: var(--text-sm);
		color: var(--ink-2);
	}

	.hint,
	.optional,
	.item-meta {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.optional {
		font-weight: var(--weight-regular);
	}

	.preview {
		padding-top: var(--space-3);
		border-top: 1px solid var(--line);
	}

	.preview h3 {
		margin: 0 0 var(--space-2);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		color: var(--ink-2);
	}

	.preview ul {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.preview li {
		display: grid;
		gap: 2px;
		min-width: 0;
	}

	.item-title {
		color: var(--ink);
	}

	.item-meta {
		overflow-wrap: anywhere;
	}

	.done {
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.done strong {
		color: var(--ink);
		font-weight: var(--weight-medium);
	}

	.done a {
		margin-left: var(--space-2);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	@media (max-width: 719px) {
		.grid {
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
