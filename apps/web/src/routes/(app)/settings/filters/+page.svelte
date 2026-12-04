<!--
	Settings → Filters (SI-554): mute words and rules that hide items before they reach the stream
	or the AI pipeline. Muted items stay findable in search. Changes are saved through
	/api/v1/filters. docs/filters.md
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		HotaruApiError,
		type FilterCondition,
		type FilterPreview,
		type FilterRule
	} from '@hotaru/sdk';
	import { Pencil, Plus, Trash2, X } from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const dates = dateSettings();

	/** The same as the limits in @hotaru/core's filters.ts. */
	const MAX_CONDITIONS = 5;
	const MAX_TEXT = 100;
	const MAX_NAME = 100;

	let rules = $state<FilterRule[]>(untrack(() => data.rules));
	let notice = $state('');
	let problem = $state('');

	const items = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`);
	const message = (e: unknown) =>
		e instanceof HotaruApiError ? (e.detail ?? e.message) : 'Couldn’t save that. Try again.';

	// The editor: a new rule, or the one being edited. A rule starts as one condition, words
	// anywhere: a mute word.
	type Draft = {
		key: number;
		/** without: words an item must not have, such as everything from a channel except Rust. */
		type: FilterCondition['type'] | 'without';
		field: 'any' | 'title' | 'content' | 'author';
		value: string;
		sourceId: string;
		kind: 'short' | 'live';
	};
	let keys = 0;
	const blank = (type: Draft['type'] = 'text'): Draft => ({
		key: keys++,
		type,
		field: 'any',
		value: '',
		sourceId: untrack(() => data.sources[0]?.id ?? ''),
		kind: 'short'
	});
	const fromCondition = (c: FilterCondition): Draft => ({
		...blank(c.type === 'text' && c.negate ? 'without' : c.type),
		...(c.type === 'text' ? { field: c.field, value: c.value } : {}),
		...(c.type === 'source' ? { sourceId: c.sourceId } : {}),
		...(c.type === 'video' ? { kind: c.kind } : {})
	});

	type Expiry = 'keep' | 'never' | '1' | '7' | '30';
	let editing = $state<FilterRule | null>(null);
	let name = $state('');
	let drafts = $state<Draft[]>([blank()]);
	let expiry = $state<Expiry>('never');
	let saving = $state(false);

	/** The editor's conditions as the API takes them; words left empty don't count yet. */
	const conditions = $derived(
		drafts.flatMap((d): FilterCondition[] => {
			if (d.type === 'text' || d.type === 'without') {
				const value = d.value.trim();
				if (!value) return [];
				return [
					{
						type: 'text',
						field: d.field,
						value,
						...(d.type === 'without' ? { negate: true } : {})
					}
				];
			}
			if (d.type === 'source') return d.sourceId ? [{ type: 'source', sourceId: d.sourceId }] : [];
			return [{ type: 'video', kind: d.kind }];
		})
	);

	// "This rule would hide 23 items": asked for as the conditions change, a moment after typing.
	let preview = $state<FilterPreview | null>(null);
	let previewProblem = $state('');
	let previewing = $state(false);
	$effect(() => {
		const body = { conditions, ruleId: editing?.id };
		if (!body.conditions.length) {
			preview = null;
			previewProblem = '';
			return;
		}
		let current = true;
		previewing = true;
		const timer = setTimeout(async () => {
			try {
				const answer = await api.previewFilter(body);
				if (current) {
					preview = answer;
					previewProblem = '';
				}
			} catch (e) {
				if (current) {
					preview = null;
					previewProblem = message(e);
				}
			} finally {
				if (current) previewing = false;
			}
		}, 300);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	});

	function expiresAt(): string | null | undefined {
		if (expiry === 'keep') return undefined;
		if (expiry === 'never') return null;
		return new Date(Date.now() + Number(expiry) * 86_400_000).toISOString();
	}

	function reset() {
		editing = null;
		name = '';
		drafts = [blank()];
		expiry = 'never';
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!conditions.length) {
			problem = 'Add at least one condition.';
			return;
		}
		saving = true;
		problem = '';
		try {
			const input = { name: name.trim() || null, conditions, expiresAt: expiresAt() };
			if (editing) {
				const saved = await api.updateFilter(editing.id, input);
				rules = rules.map((r) => (r.id === saved.id ? saved : r));
				notice = `Saved “${saved.name}”. It mutes ${items(saved.mutedCount)}.`;
			} else {
				const saved = await api.createFilter(input);
				rules = [saved, ...rules];
				notice = `Added “${saved.name}”. It mutes ${items(saved.mutedCount)}.`;
			}
			reset();
		} catch (e) {
			problem = message(e);
		} finally {
			saving = false;
		}
	}

	async function edit(rule: FilterRule) {
		editing = rule;
		name = rule.name;
		drafts = rule.conditions.map(fromCondition);
		expiry = rule.expiresAt ? 'keep' : 'never';
		await tick();
		document.getElementById(`${id}-name`)?.focus();
	}

	async function setEnabled(rule: FilterRule, enabled: boolean) {
		problem = '';
		try {
			const saved = await api.updateFilter(rule.id, { enabled });
			rules = rules.map((r) => (r.id === saved.id ? saved : r));
			notice = enabled
				? `“${saved.name}” is on. It mutes ${items(saved.mutedCount)}.`
				: `“${saved.name}” is off. Its items are back.`;
		} catch (e) {
			problem = message(e);
			rules = await api.filters();
		}
	}

	// Deleting asks first.
	let deleting = $state<FilterRule | null>(null);
	let deleteOpen = $state(false);

	async function remove() {
		const rule = deleting;
		deleteOpen = false;
		if (!rule) return;
		problem = '';
		try {
			await api.deleteFilter(rule.id);
			rules = rules.filter((r) => r.id !== rule.id);
			if (editing?.id === rule.id) reset();
			notice = `Deleted “${rule.name}”. Its items are back.`;
		} catch (e) {
			problem = message(e);
		}
	}

	const statusText = (rule: FilterRule) => {
		if (rule.status === 'expired') return 'Expired';
		if (rule.status === 'paused') return 'Off';
		return rule.expiresAt ? `Until ${shortDate(rule.expiresAt, dates())}` : 'On';
	};

	const id = $props.id();
</script>

<svelte:head>
	<title>Filters · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Filters</h1>
		<p class="lede">
			Mute words and rules hide items before they reach your stream, so the AI never reads them
			either. Muted items stay in <a href={resolve('/(app)/search')}>search</a>, marked with the
			rule that muted them.
		</p>
	</header>

	<Card aria-labelledby="{id}-editor">
		<h2 id="{id}-editor">{editing ? `Edit “${editing.name}”` : 'New rule'}</h2>
		<p class="note">
			Words match as whole words, in any case: “AI” mutes “AI news” but not “said”. An item has to
			meet every condition. To keep only one topic of a channel, pick its source and add
			<em>Without words</em> with the topic: everything else from it is muted.
		</p>
		<form class="editor" onsubmit={save}>
			<fieldset class="conditions">
				<legend>Mute items with</legend>
				{#each drafts as draft, n (draft.key)}
					<div class="condition" role="group" aria-label="Condition {n + 1}">
						<label class="type">
							<span class="visually-hidden">Kind of condition {n + 1}</span>
							<select bind:value={draft.type}>
								<option value="text">Words</option>
								<option value="without">Without words</option>
								<option value="source" disabled={!data.sources.length}>Source</option>
								<option value="video">YouTube video</option>
							</select>
						</label>
						{#if draft.type === 'text' || draft.type === 'without'}
							<label class="value">
								<span class="visually-hidden">
									{draft.type === 'without' ? 'Words to keep' : 'Words to mute'}
								</span>
								<input
									bind:value={draft.value}
									maxlength={MAX_TEXT}
									placeholder={draft.type === 'without'
										? 'rust, svelte, …'
										: 'election, sponsored, …'}
									autocomplete="off"
								/>
							</label>
							<label class="field">
								<span class="visually-hidden">Where</span>
								<select bind:value={draft.field}>
									<option value="any">Anywhere</option>
									<option value="title">In the title</option>
									<option value="content">In the text</option>
									<option value="author">By author</option>
								</select>
							</label>
						{:else if draft.type === 'source'}
							<label class="value wide">
								<span class="visually-hidden">Source</span>
								<select bind:value={draft.sourceId}>
									{#each data.sources as source (source.id)}
										<option value={source.id}>{source.title}</option>
									{/each}
								</select>
							</label>
						{:else}
							<label class="value wide">
								<span class="visually-hidden">Kind of video</span>
								<select bind:value={draft.kind}>
									<option value="short">Shorts</option>
									<option value="live">Live streams</option>
								</select>
							</label>
						{/if}
						{#if drafts.length > 1}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								aria-label="Remove condition {n + 1}"
								title="Remove"
								onclick={() => (drafts = drafts.filter((d) => d.key !== draft.key))}
							>
								{#snippet icon()}<X />{/snippet}
							</Button>
						{/if}
					</div>
				{/each}
				{#if drafts.length < MAX_CONDITIONS}
					<div>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onclick={() => (drafts = [...drafts, blank()])}
						>
							{#snippet icon()}<Plus />{/snippet}
							And …
						</Button>
					</div>
				{/if}
			</fieldset>

			<div class="details">
				<label>
					Name <span class="optional">(optional)</span>
					<input
						id="{id}-name"
						bind:value={name}
						maxlength={MAX_NAME}
						placeholder="Named after its conditions"
						autocomplete="off"
					/>
				</label>
				<label>
					Mute for
					<select bind:value={expiry}>
						{#if editing?.expiresAt}
							<option value="keep">Until {shortDate(editing.expiresAt, dates())}</option>
						{/if}
						<option value="never">Until I delete it</option>
						<option value="1">1 day</option>
						<option value="7">7 days</option>
						<option value="30">30 days</option>
					</select>
				</label>
			</div>

			<div class="preview" role="status" aria-live="polite" aria-busy={previewing}>
				{#if previewProblem}
					<p class="problem">{previewProblem}</p>
				{:else if preview}
					<p>
						{#if preview.count}
							This rule would hide <strong>{items(preview.count)}</strong>.
						{:else}
							This rule would hide no items yet. It mutes new ones as they arrive.
						{/if}
					</p>
					{#if preview.items.length}
						<ul aria-label="Items it would hide">
							{#each preview.items as item (item.itemId)}
								<li>
									<span class="title">{item.title}</span>
									<span class="source">{item.sourceTitle}</span>
								</li>
							{/each}
						</ul>
					{/if}
				{:else}
					<p class="note">Type the words to mute to see what the rule would hide.</p>
				{/if}
			</div>

			<div class="actions">
				{#if editing}
					<Button type="button" variant="ghost" onclick={reset}>Cancel</Button>
				{/if}
				<Button variant="primary" loading={saving}>
					{#snippet icon()}<Plus />{/snippet}
					{editing ? 'Save rule' : 'Add rule'}
				</Button>
			</div>
		</form>
	</Card>

	<section class="list" aria-labelledby="{id}-yours">
		<h2 id="{id}-yours">Your rules</h2>
		<div role="status" class="notice">{notice}</div>
		{#if problem}<p role="alert">{problem}</p>{/if}

		{#if rules.length}
			<ul class="rules">
				{#each rules as rule (rule.id)}
					<li class={{ off: rule.status !== 'active' }} aria-label={rule.name}>
						<div class="head">
							<div class="text">
								<span class="name">{rule.name}</span>
								{#if rule.name !== `Mute ${rule.description}`}
									<span class="description">{rule.description}</span>
								{/if}
								<span class="meta">
									{statusText(rule)} · Mutes {items(rule.mutedCount)}
								</span>
							</div>
							<span class="row-actions">
								<Button
									variant="ghost"
									size="sm"
									aria-label="Edit {rule.name}"
									title="Edit"
									onclick={() => edit(rule)}
								>
									{#snippet icon()}<Pencil />{/snippet}
								</Button>
								<Button
									variant="ghost"
									size="sm"
									aria-label="Delete {rule.name}"
									title="Delete"
									onclick={() => {
										deleting = rule;
										deleteOpen = true;
									}}
								>
									{#snippet icon()}<Trash2 />{/snippet}
								</Button>
							</span>
						</div>
						{#if rule.status !== 'expired'}
							<Toggle
								class="switch"
								label="On"
								aria-label="{rule.name} on"
								checked={rule.enabled}
								onchange={(event) => setEnabled(rule, event.currentTarget.checked)}
							/>
						{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="note">No rules yet. Add one above to mute a word, a source’s ads or Shorts.</p>
		{/if}
	</section>
</main>

<Dialog bind:open={deleteOpen} title="Delete the rule “{deleting?.name}”?">
	<p>
		The {deleting ? items(deleting.mutedCount) : 'items'} it mutes come back to your stream, unless another
		rule mutes them.
	</p>
	{#snippet actions()}
		<Button onclick={() => (deleteOpen = false)}>Cancel</Button>
		<Button variant="danger" onclick={remove}>Delete</Button>
	{/snippet}
</Dialog>

<style>
	.note,
	.optional,
	.description,
	.meta,
	.source {
		color: var(--ink-3);
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
	}

	.editor {
		display: grid;
		gap: var(--space-4);
	}

	.conditions {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		border: 0;
	}

	.conditions legend {
		margin-bottom: var(--space-2);
		padding: 0;
		font-weight: var(--weight-medium);
	}

	.condition {
		display: grid;
		grid-template-columns: minmax(8rem, 10rem) minmax(0, 1fr) minmax(8rem, 10rem) auto;
		align-items: center;
		gap: var(--space-2);
	}

	.condition label :is(input, select) {
		width: 100%;
		margin-top: 0;
	}

	.condition .wide {
		grid-column: 2 / 4;
	}

	.details {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 14rem);
		gap: var(--space-4);
	}

	.preview {
		padding: var(--space-3) var(--space-4);
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
	}

	.preview p {
		margin: 0;
	}

	.preview ul {
		display: grid;
		gap: var(--space-1);
		margin: var(--space-2) 0 0;
		padding: 0;
		list-style: none;
	}

	.preview li {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--space-2);
		min-width: 0;
	}

	.preview .title {
		overflow-wrap: anywhere;
	}

	.problem {
		color: var(--danger, var(--ink));
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	.list {
		display: grid;
		gap: var(--space-4);
	}

	.notice {
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.notice:empty {
		display: none;
	}

	.rules {
		margin: 0;
		padding: 0;
		list-style: none;
		border-top: 1px solid var(--line-strong);
	}

	.rules li {
		display: grid;
		gap: var(--space-2);
		padding: var(--space-3) 0;
		border-bottom: 1px solid var(--line);
	}

	.head {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
	}

	.text {
		display: grid;
		flex: 1;
		gap: 2px;
		min-width: 0;
	}

	.name {
		font-weight: var(--weight-medium);
		overflow-wrap: anywhere;
	}

	.off .name {
		color: var(--ink-3);
	}

	.row-actions {
		display: flex;
		gap: var(--space-1);
	}

	.rules :global(.switch) {
		max-width: 12rem;
	}

	@media (max-width: 719px) {
		.condition {
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
		}

		.condition .value {
			grid-column: 1 / -1;
			grid-row: 2;
		}

		.details {
			grid-template-columns: minmax(0, 1fr);
		}

		.actions {
			flex-direction: column-reverse;
		}

		.actions :global(.button) {
			width: 100%;
		}
	}
</style>
