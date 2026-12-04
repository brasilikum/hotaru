<!--
	Settings → Rules: when a new item meets a rule's conditions, its actions run: mark as read,
	star, save to Raindrop, send to Readwise Reader or MyMind. The conditions are the same as a filter rule's; where Filters hide
	items, rules do something with them. Changes are saved through /api/v1/rules. docs/rules.md
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		HotaruApiError,
		type ActionRule,
		type FilterCondition,
		type FilterPreview,
		type RaindropChoicesResponse,
		type ReadwiseLocation,
		type RuleAction
	} from '@hotaru/sdk';
	import { Pencil, Plus, Trash2, X } from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import TagInput from '#lib/components/ui/TagInput.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { dateSettings } from '#lib/date-settings.ts';
	import { shortDate } from '#lib/dates.ts';
	import { collectionOptions, indented } from '#lib/raindrop.ts';
	import { LOCATION_LABELS } from '#lib/forwarding/labels.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const dates = dateSettings();

	/** The same as the limits in @hotaru/core's filters.ts and raindrop.ts. */
	const MAX_CONDITIONS = 5;
	const MAX_TEXT = 100;
	const MAX_NAME = 100;
	const MAX_TAGS = 30;

	let rules = $state<ActionRule[]>(untrack(() => data.rules));
	let notice = $state('');
	let problem = $state('');

	const items = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`);
	const message = (e: unknown) =>
		e instanceof HotaruApiError ? (e.detail ?? e.message) : 'Couldn’t save that. Try again.';

	// The editor: a new rule, or the one being edited. A rule starts as one condition, words
	// anywhere.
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

	let editing = $state<ActionRule | null>(null);
	let name = $state('');
	let drafts = $state<Draft[]>([blank()]);
	let markRead = $state(false);
	let star = $state(false);
	let raindrop = $state(false);
	/** Null: the default collection, as set under Raindrop.io. */
	let collectionId = $state<number | null>(null);
	let tags = $state<string[]>([]);
	// Readwise Reader and MyMind (SI-562). Null location or space: the connection's default.
	let readwise = $state(false);
	let readwiseLocation = $state<ReadwiseLocation | null>(null);
	let readwiseTags = $state<string[]>([]);
	let mymind = $state(false);
	let mymindSpaceId = $state<string | null>(null);
	let mymindTags = $state<string[]>([]);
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

	const actions = $derived.by((): RuleAction[] => {
		const out: RuleAction[] = [];
		if (markRead) out.push({ type: 'read' });
		if (star) out.push({ type: 'star' });
		if (raindrop)
			out.push({
				type: 'raindrop',
				...(collectionId !== null ? { collectionId } : {}),
				...(tags.length ? { tags } : {})
			});
		if (readwise)
			out.push({
				type: 'readwise',
				...(readwiseLocation ? { location: readwiseLocation } : {}),
				...(readwiseTags.length ? { tags: readwiseTags } : {})
			});
		if (mymind)
			out.push({
				type: 'mymind',
				...(mymindSpaceId ? { spaceId: mymindSpaceId } : {}),
				...(mymindTags.length ? { tags: mymindTags } : {})
			});
		return out;
	});

	// MyMind's spaces, asked for once the MyMind action is chosen.
	let spaces = $state<{ id: string; name: string }[] | null>(null);
	let spacesProblem = $state('');
	let askedSpaces = false;
	$effect(() => {
		if (!mymind || !data.forwardTo.mymind || askedSpaces) return;
		askedSpaces = true;
		api
			.mymindSpaces()
			.then((answer) => (spaces = answer.spaces))
			.catch((e) => (spacesProblem = message(e)));
	});

	// Raindrop's collections and tags, asked for once the Raindrop action is chosen.
	let choices = $state<RaindropChoicesResponse | null>(null);
	let choicesProblem = $state('');
	let loadingChoices = $state(false);
	const collections = $derived(choices ? collectionOptions(choices.collections) : []);
	const suggestions = $derived(choices?.tags.map((t) => t.name) ?? []);
	// Asked once per page: a failure shows, and isn't asked again in a loop.
	let askedChoices = false;
	$effect(() => {
		if (!raindrop || !data.raindrop || askedChoices) return;
		askedChoices = true;
		loadingChoices = true;
		api
			.raindropChoices()
			.then((answer) => (choices = answer))
			.catch((e) => (choicesProblem = message(e)))
			.finally(() => (loadingChoices = false));
	});

	// "Matches 23 of your items now": asked for as the conditions change, a moment after typing.
	let preview = $state<FilterPreview | null>(null);
	let previewProblem = $state('');
	let previewing = $state(false);
	$effect(() => {
		const body = { conditions };
		if (!body.conditions.length) {
			preview = null;
			previewProblem = '';
			return;
		}
		let current = true;
		previewing = true;
		const timer = setTimeout(async () => {
			try {
				const answer = await api.previewActionRule(body);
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

	function reset() {
		editing = null;
		name = '';
		drafts = [blank()];
		markRead = false;
		star = false;
		raindrop = false;
		collectionId = null;
		tags = [];
		readwise = false;
		readwiseLocation = null;
		readwiseTags = [];
		mymind = false;
		mymindSpaceId = null;
		mymindTags = [];
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!conditions.length) {
			problem = 'Add at least one condition.';
			return;
		}
		if (!actions.length) {
			problem = 'Choose at least one action.';
			return;
		}
		saving = true;
		problem = '';
		try {
			const input = { name: name.trim() || null, conditions, actions };
			if (editing) {
				const saved = await api.updateActionRule(editing.id, input);
				rules = rules.map((r) => (r.id === saved.id ? saved : r));
				notice = `Saved “${saved.name}”.`;
			} else {
				const saved = await api.createActionRule(input);
				rules = [saved, ...rules];
				notice = `Added “${saved.name}”. It runs on new items from now on.`;
			}
			reset();
		} catch (e) {
			problem = message(e);
		} finally {
			saving = false;
		}
	}

	async function edit(rule: ActionRule) {
		editing = rule;
		name = rule.name;
		drafts = rule.conditions.map(fromCondition);
		markRead = rule.actions.some((a) => a.type === 'read');
		star = rule.actions.some((a) => a.type === 'star');
		const save = rule.actions.find((a) => a.type === 'raindrop');
		raindrop = !!save;
		collectionId = save?.collectionId ?? null;
		tags = save?.tags ?? [];
		const toReadwise = rule.actions.find((a) => a.type === 'readwise');
		readwise = !!toReadwise;
		readwiseLocation = toReadwise?.location ?? null;
		readwiseTags = toReadwise?.tags ?? [];
		const toMymind = rule.actions.find((a) => a.type === 'mymind');
		mymind = !!toMymind;
		mymindSpaceId = toMymind?.spaceId ?? null;
		mymindTags = toMymind?.tags ?? [];
		await tick();
		document.getElementById(`${id}-name`)?.focus();
	}

	async function setEnabled(rule: ActionRule, enabled: boolean) {
		problem = '';
		try {
			const saved = await api.updateActionRule(rule.id, { enabled });
			rules = rules.map((r) => (r.id === saved.id ? saved : r));
			notice = enabled ? `“${saved.name}” is on.` : `“${saved.name}” is off.`;
		} catch (e) {
			problem = message(e);
			rules = await api.actionRules();
		}
	}

	// Deleting asks first.
	let deleting = $state<ActionRule | null>(null);
	let deleteOpen = $state(false);

	async function remove() {
		const rule = deleting;
		deleteOpen = false;
		if (!rule) return;
		problem = '';
		try {
			await api.deleteActionRule(rule.id);
			rules = rules.filter((r) => r.id !== rule.id);
			if (editing?.id === rule.id) reset();
			notice = `Deleted “${rule.name}”.`;
		} catch (e) {
			problem = message(e);
		}
	}

	const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
	const metaText = (rule: ActionRule) => {
		const status = rule.status === 'paused' ? 'Off' : 'On';
		if (!rule.appliedCount) return `${status} · Ran on no items yet`;
		const last = rule.lastAppliedAt ? `, last ${shortDate(rule.lastAppliedAt, dates())}` : '';
		return `${status} · Ran on ${items(rule.appliedCount)}${last}`;
	};

	const id = $props.id();
</script>

<svelte:head>
	<title>Rules · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Rules</h1>
		<p class="lede">
			When a new item meets a rule’s conditions, the rule marks it as read, stars it or saves it to
			Raindrop.io. To hide items instead, use <a href={resolve('/(app)/settings/filters')}
				>Filters</a
			>.
		</p>
	</header>

	<Card aria-labelledby="{id}-editor">
		<h2 id="{id}-editor">{editing ? `Edit “${editing.name}”` : 'New rule'}</h2>
		<p class="note">
			A rule runs on items as they arrive, not on the ones already in your stream. Muted items run
			no rule. Words match as whole words, in any case, and an item has to meet every condition.
		</p>
		<form class="editor" onsubmit={save}>
			<fieldset class="conditions">
				<legend>When a new item has</legend>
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
									{draft.type === 'without' ? 'Words it doesn’t have' : 'Words'}
								</span>
								<input
									bind:value={draft.value}
									maxlength={MAX_TEXT}
									placeholder="svelte, release notes, …"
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

			<fieldset class="do">
				<legend>Then</legend>
				<Toggle label="Mark as read" bind:checked={markRead} />
				<Toggle label="Star" bind:checked={star} />
				<Toggle
					label="Save to Raindrop.io"
					hint={data.raindrop ? 'Sent within a minute of the item arriving' : undefined}
					disabled={!data.raindrop && !raindrop}
					bind:checked={raindrop}
				/>
				{#if !data.raindrop}
					<p class="note">
						<a href={resolve('/(app)/settings/raindrop')}>Connect Raindrop.io</a> to save items with a
						rule.
					</p>
				{:else if raindrop}
					<div class="raindrop">
						<label>
							Collection
							<select bind:value={collectionId} disabled={loadingChoices}>
								<option value={null}>{loadingChoices ? 'Loading…' : 'Default collection'}</option>
								{#if collectionId !== null && !collections.some((c) => c.id === collectionId)}
									<option value={collectionId}>Collection {collectionId}</option>
								{/if}
								{#each collections as option (option.id)}
									<option value={option.id}>{indented(option)}</option>
								{/each}
							</select>
						</label>
						<TagInput
							label="Tags"
							bind:tags
							{suggestions}
							maxTags={MAX_TAGS}
							placeholder="Add a tag"
						/>
						{#if choicesProblem}<p class="problem">{choicesProblem}</p>{/if}
					</div>
				{/if}
				<Toggle
					label="Send to Readwise Reader"
					hint={data.forwardTo.readwise ? 'Whatever the routing says, within a minute' : undefined}
					disabled={!data.forwardTo.readwise && !readwise}
					bind:checked={readwise}
				/>
				{#if !data.forwardTo.readwise}
					<p class="note">
						<a href={resolve('/(app)/settings/readwise')}>Connect Readwise Reader</a> to send items with
						a rule.
					</p>
				{:else if readwise}
					<div class="raindrop">
						<label>
							Location
							<select bind:value={readwiseLocation}>
								<option value={null}>Default location</option>
								{#each Object.entries(LOCATION_LABELS) as [value, label] (value)}
									<option {value}>{label}</option>
								{/each}
							</select>
						</label>
						<TagInput
							label="Tags"
							bind:tags={readwiseTags}
							maxTags={MAX_TAGS}
							placeholder="Add a tag"
						/>
					</div>
				{/if}
				<Toggle
					label="Send to MyMind"
					hint={data.forwardTo.mymind ? 'Whatever the routing says, within a minute' : undefined}
					disabled={!data.forwardTo.mymind && !mymind}
					bind:checked={mymind}
				/>
				{#if !data.forwardTo.mymind}
					<p class="note">
						<a href={resolve('/(app)/settings/mymind')}>Connect MyMind</a> to send items with a rule.
					</p>
				{:else if mymind}
					<div class="raindrop">
						<label>
							Space
							<select bind:value={mymindSpaceId} disabled={!spaces}>
								<option value={null}>{spaces ? 'Default space' : 'Loading…'}</option>
								{#if mymindSpaceId !== null && !spaces?.some((sp) => sp.id === mymindSpaceId)}
									<option value={mymindSpaceId}>Space {mymindSpaceId}</option>
								{/if}
								{#each spaces ?? [] as space (space.id)}
									<option value={space.id}>{space.name}</option>
								{/each}
							</select>
						</label>
						<TagInput
							label="Tags"
							bind:tags={mymindTags}
							maxTags={MAX_TAGS}
							placeholder="Add a tag"
						/>
						{#if spacesProblem}<p class="problem">{spacesProblem}</p>{/if}
					</div>
				{/if}
			</fieldset>

			<label class="name-field">
				Name <span class="optional">(optional)</span>
				<input
					id="{id}-name"
					bind:value={name}
					maxlength={MAX_NAME}
					placeholder="Named after its actions and conditions"
					autocomplete="off"
				/>
			</label>

			<div class="preview" role="status" aria-live="polite" aria-busy={previewing}>
				{#if previewProblem}
					<p class="problem">{previewProblem}</p>
				{:else if preview}
					<p>
						{#if preview.count}
							These conditions match <strong>{items(preview.count)}</strong> in your stream now. The rule
							leaves them as they are and runs on new ones.
						{:else}
							These conditions match no items yet. The rule runs on new ones as they arrive.
						{/if}
					</p>
					{#if preview.items.length}
						<ul aria-label="Items the conditions match">
							{#each preview.items as item (item.itemId)}
								<li>
									<span class="title">{item.title}</span>
									<span class="source">{item.sourceTitle}</span>
								</li>
							{/each}
						</ul>
					{/if}
				{:else}
					<p class="note">Type some words to see which items the rule would catch.</p>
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
								{#if rule.name !== `${capitalized(rule.actionsDescription)}: ${rule.description}`}
									<span class="description"
										>{capitalized(rule.actionsDescription)}: {rule.description}</span
									>
								{/if}
								<span class="meta">{metaText(rule)}</span>
								{#if rule.warnings.includes('raindrop_not_connected')}
									<span class="problem">
										Raindrop.io isn’t connected, so nothing is saved.
										<a href={resolve('/(app)/settings/raindrop')}>Connect it</a>
									</span>
								{/if}
								{#if rule.warnings.includes('readwise_not_connected')}
									<span class="problem">
										Readwise Reader isn’t connected, so nothing is sent.
										<a href={resolve('/(app)/settings/readwise')}>Connect it</a>
									</span>
								{/if}
								{#if rule.warnings.includes('mymind_not_connected')}
									<span class="problem">
										MyMind isn’t connected, so nothing is sent.
										<a href={resolve('/(app)/settings/mymind')}>Connect it</a>
									</span>
								{/if}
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
						<Toggle
							class="switch"
							label="On"
							aria-label="{rule.name} on"
							checked={rule.enabled}
							onchange={(event) => setEnabled(rule, event.currentTarget.checked)}
						/>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="note">
				No rules yet. Add one above to star a favorite author, save a topic to Raindrop.io or mark a
				noisy source as read.
			</p>
		{/if}
	</section>
</main>

<Dialog bind:open={deleteOpen} title="Delete the rule “{deleting?.name}”?">
	<p>New items won’t run it any more. Items it already ran on stay as they are.</p>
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

	fieldset {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		border: 0;
	}

	legend {
		margin-bottom: var(--space-2);
		padding: 0;
		font-weight: var(--weight-medium);
	}

	.do {
		max-width: 28rem;
	}

	.do .note {
		margin: 0;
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

	.raindrop {
		display: grid;
		gap: var(--space-3);
		padding-left: var(--space-4);
		border-left: 2px solid var(--line);
	}

	.raindrop select {
		width: 100%;
	}

	.name-field input {
		width: 100%;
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
		font-size: var(--text-sm);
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

		.do {
			max-width: none;
		}

		.actions {
			flex-direction: column-reverse;
		}

		.actions :global(.button) {
			width: 100%;
		}
	}
</style>
