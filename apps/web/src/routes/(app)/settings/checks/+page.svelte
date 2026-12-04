<!--
	Settings → Checks (SI-567): your own questions about every item, next to Signal, Facts and Hype.
	jev answers them in the gate's call, and cards show each answer as a colored icon. A draft can
	be tried on your newest items before it's saved. Changes go through /api/v1/checks.
	docs/checks.md
-->
<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		CHECK_ICONS,
		HotaruApiError,
		type Check,
		type CheckIcon,
		type CheckPreviewResponse,
		type CreateCheckRequest
	} from '@hotaru/sdk';
	import { ArrowDown, ArrowUp, FlaskConical, Pencil, Plus, Trash2, X } from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import { answerColor, answerText, shows } from '#lib/checks/answers.ts';
	import { checkIcons } from '#lib/checks/icons.ts';
	import { aiOff } from '#lib/ai.svelte.ts';
	import AiOff from '#lib/components/ai/AiOff.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Card from '#lib/components/ui/Card.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { usd } from '#lib/money.ts';
	import { api } from '#lib/stream/stream.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** The same as the limits in @hotaru/core's checks.ts. */
	const MAX_NAME = 40;
	const MAX_QUESTION = 300;
	const MAX_END = 80;
	const MAX_OPTION = 60;
	const MAX_OPTIONS = 8;

	let list = $state<Check[]>(untrack(() => data.checks));
	let notice = $state('');
	let problem = $state('');

	const message = (e: unknown) =>
		e instanceof HotaruApiError ? (e.detail ?? e.message) : 'Couldn’t save that. Try again.';

	/** Cards everywhere read the checks from the layout: reload it after a change. */
	const refresh = () => invalidateAll();

	// The editor: a new check, or the one being edited.
	type Draft = {
		name: string;
		icon: CheckIcon;
		type: Check['type'];
		question: string;
		low: string;
		high: string;
		levels: number;
		options: { key: number; text: string }[];
		colors: Check['colors'];
	};
	let keys = 0;
	const option = (text = '') => ({ key: keys++, text });
	const blank = (): Draft => ({
		name: '',
		icon: 'scale',
		type: 'scale',
		question: '',
		low: '',
		high: '',
		levels: 5,
		options: [option(), option()],
		colors: 'sides'
	});

	/** Ideas to start from. Wording decides the result: try one on your items before saving. */
	const starters: (Omit<Draft, 'options'> & { options?: string[] })[] = [
		{
			name: 'Sponsored',
			icon: 'badge-dollar-sign',
			type: 'yesno',
			question: 'Is this a sponsored post, an ad, or affiliate marketing?',
			low: 'No',
			high: 'Yes',
			levels: 5,
			colors: 'low_good'
		},
		{
			name: 'Politics',
			icon: 'landmark',
			type: 'scale',
			question: 'Does the item lean politically left or right?',
			low: 'Left',
			high: 'Right',
			levels: 5,
			colors: 'sides'
		},
		{
			name: 'AI stance',
			icon: 'bot',
			type: 'scale',
			question: 'Is the item for or against AI?',
			low: 'Against AI',
			high: 'For AI',
			levels: 5,
			colors: 'sides'
		},
		{
			name: 'Depth',
			icon: 'brain',
			type: 'scale',
			question:
				'How deep is the reasoning: are the arguments backed by evidence, and do they weigh other views?',
			low: 'Shallow',
			high: 'Deep',
			levels: 5,
			colors: 'high_good'
		}
	];

	let editing = $state<Check | null>(null);
	let draft = $state<Draft>(blank());
	let saving = $state(false);

	const fromCheck = (check: Check): Draft => ({
		name: check.name,
		icon: check.icon,
		type: check.type,
		question: check.question,
		low: check.low ?? '',
		high: check.high ?? '',
		levels: check.levels ?? 5,
		options: (check.options ?? ['', '']).map((text) => option(text)),
		colors: check.colors
	});

	/** The draft as the API takes it. */
	const input = $derived<CreateCheckRequest>({
		name: draft.name.trim(),
		icon: draft.icon,
		type: draft.type,
		question: draft.question.trim(),
		...(draft.type === 'choice'
			? { options: draft.options.map((o) => o.text.trim()).filter(Boolean) }
			: {
					low: draft.low.trim() || (draft.type === 'yesno' ? 'No' : ''),
					high: draft.high.trim() || (draft.type === 'yesno' ? 'Yes' : ''),
					colors: draft.colors,
					...(draft.type === 'scale' ? { levels: draft.levels } : {})
				})
	});

	/** What's missing before the draft can be tried or saved; empty when it's complete. */
	const missing = $derived.by(() => {
		if (!input.name) return 'Give the check a name.';
		if (!input.question) return 'Write the question.';
		if (input.type === 'scale' && (!input.low || !input.high)) return 'Name both ends.';
		if (input.type === 'choice' && (input.options?.length ?? 0) < 2)
			return 'Give at least two options.';
		return '';
	});

	function reset() {
		editing = null;
		draft = blank();
		preview = null;
		previewProblem = '';
	}

	function start(starter: (typeof starters)[number]) {
		editing = null;
		draft = { ...starter, options: (starter.options ?? ['', '']).map((text) => option(text)) };
		preview = null;
		document.getElementById(`${id}-name`)?.focus();
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (missing) {
			problem = missing;
			return;
		}
		saving = true;
		problem = '';
		try {
			if (editing) {
				const saved = await api.updateCheck(editing.id, input);
				list = list.map((c) => (c.id === saved.id ? saved : c));
				notice = `Saved “${saved.name}”.`;
			} else {
				const saved = await api.createCheck(input);
				list = [...list, saved];
				notice = `Added “${saved.name}”. It checks new items from now on.`;
			}
			reset();
			await refresh();
		} catch (e) {
			problem = message(e);
		} finally {
			saving = false;
		}
	}

	async function edit(check: Check) {
		editing = check;
		draft = fromCheck(check);
		preview = null;
		await tick();
		document.getElementById(`${id}-name`)?.focus();
	}

	async function change(check: Check, patch: Parameters<typeof api.updateCheck>[1], done: string) {
		problem = '';
		try {
			const saved = await api.updateCheck(check.id, patch);
			list = list.map((c) => (c.id === saved.id ? saved : c));
			notice = done;
			await refresh();
		} catch (e) {
			problem = message(e);
			list = await api.checks();
		}
	}

	/** Swaps a check with its neighbor in the order. */
	async function move(index: number, by: -1 | 1) {
		const a = list[index];
		const b = list[index + by];
		if (!a || !b) return;
		problem = '';
		try {
			await api.updateCheck(a.id, { position: index + by });
			await api.updateCheck(b.id, { position: index });
			list = await api.checks();
			notice = `Moved “${a.name}” ${by < 0 ? 'up' : 'down'}.`;
			await refresh();
		} catch (e) {
			problem = message(e);
		}
	}

	// Deleting asks first.
	let deleting = $state<Check | null>(null);
	let deleteOpen = $state(false);

	async function remove() {
		const check = deleting;
		deleteOpen = false;
		if (!check) return;
		problem = '';
		try {
			await api.deleteCheck(check.id);
			list = list.filter((c) => c.id !== check.id);
			if (editing?.id === check.id) reset();
			notice = `Deleted “${check.name}” and its answers.`;
			await refresh();
		} catch (e) {
			problem = message(e);
		}
	}

	// Trying the draft on recent items: paid, so only when asked.
	let preview = $state<CheckPreviewResponse | null>(null);
	let previewProblem = $state('');
	let previewing = $state(false);

	async function tryIt() {
		if (missing) {
			previewProblem = missing;
			return;
		}
		previewing = true;
		previewProblem = '';
		try {
			preview = await api.previewCheck(input);
		} catch (e) {
			preview = null;
			previewProblem = message(e);
		} finally {
			previewing = false;
		}
	}

	const typeLabels = { yesno: 'Yes or no', scale: 'Scale', choice: 'Choice' } as const;
	const colorLabels = {
		yesno: {
			low_good: 'A yes is bad',
			high_good: 'A yes is good',
			sides: 'Neither'
		},
		scale: {
			sides: 'Neither end is bad',
			high_good: 'The right end is good',
			low_good: 'The left end is good'
		}
	} as const;

	const describe = (check: Check) =>
		check.type === 'choice'
			? `Choice: ${check.options?.join(', ')}`
			: check.type === 'yesno'
				? `Yes or no: ${check.low} or ${check.high}`
				: `Scale: ${check.low} to ${check.high}, ${check.levels} levels`;

	const costOf = (check: Check) => data.costs.checks.find((c) => c.checkId === check.id);
	const monthly = (amount: number) => (amount < 0.01 ? 'under $0.01' : `about ${usd(amount)}`);

	const id = $props.id();
</script>

<svelte:head>
	<title>Checks · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Checks</h1>
		<p class="lede">
			Your own questions about every item, next to Signal, Facts and Hype: “Is this sponsored?”,
			“Left or right?”. The AI answers them when it judges a new item, and cards show each answer as
			a colored icon. Tap an icon for the exact value. You can sort and filter the stream by a
			check.
		</p>
	</header>

	{#if aiOff()}
		<AiOff lead="Checks aren’t answered, and can’t be tried, while AI is off for you." />
	{/if}

	<Card aria-labelledby="{id}-editor">
		<h2 id="{id}-editor">{editing ? `Edit “${editing.name}”` : 'New check'}</h2>
		{#if !editing}
			<div class="starters">
				<span class="note">Start from</span>
				{#each starters as starter (starter.name)}
					{@const Icon = checkIcons[starter.icon]}
					<Button type="button" variant="ghost" size="sm" onclick={() => start(starter)}>
						{#snippet icon()}<Icon />{/snippet}
						{starter.name}
					</Button>
				{/each}
			</div>
		{/if}
		<form class="editor" onsubmit={save}>
			<div class="row">
				<label>
					Name
					<input
						id="{id}-name"
						bind:value={draft.name}
						maxlength={MAX_NAME}
						placeholder="Politics"
						autocomplete="off"
					/>
				</label>
				<fieldset class="types">
					<legend>Kind</legend>
					<span class="segmented">
						{#each Object.entries(typeLabels) as [value, label] (value)}
							<label>
								<input type="radio" bind:group={draft.type} {value} />
								<span>{label}</span>
							</label>
						{/each}
					</span>
				</fieldset>
			</div>

			<label>
				Question
				<textarea
					bind:value={draft.question}
					maxlength={MAX_QUESTION}
					rows="2"
					placeholder={draft.type === 'yesno'
						? 'Is this a sponsored post or an ad?'
						: draft.type === 'scale'
							? 'Does the item lean politically left or right?'
							: 'Which camp does the author belong to?'}></textarea>
			</label>

			{#if draft.type === 'choice'}
				<fieldset class="options">
					<legend>Options</legend>
					{#each draft.options as opt, n (opt.key)}
						<div class="option">
							<label class="grow">
								<span class="visually-hidden">Option {n + 1}</span>
								<input
									bind:value={opt.text}
									maxlength={MAX_OPTION}
									placeholder="Option {n + 1}"
									autocomplete="off"
								/>
							</label>
							{#if draft.options.length > 2}
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label="Remove option {n + 1}"
									title="Remove"
									onclick={() => (draft.options = draft.options.filter((o) => o.key !== opt.key))}
								>
									{#snippet icon()}<X />{/snippet}
								</Button>
							{/if}
						</div>
					{/each}
					{#if draft.options.length < MAX_OPTIONS}
						<div>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onclick={() => (draft.options = [...draft.options, option()])}
							>
								{#snippet icon()}<Plus />{/snippet}
								Option
							</Button>
						</div>
					{/if}
				</fieldset>
			{:else}
				<div class="row">
					<label>
						{draft.type === 'yesno' ? 'No reads as' : 'Left end (0)'}
						<input
							bind:value={draft.low}
							maxlength={MAX_END}
							placeholder={draft.type === 'yesno' ? 'No' : 'Left'}
							autocomplete="off"
						/>
					</label>
					<label>
						{draft.type === 'yesno' ? 'Yes reads as' : 'Right end (100)'}
						<input
							bind:value={draft.high}
							maxlength={MAX_END}
							placeholder={draft.type === 'yesno' ? 'Yes' : 'Right'}
							autocomplete="off"
						/>
					</label>
					{#if draft.type === 'scale'}
						<label>
							Levels
							<select bind:value={draft.levels}>
								{#each [2, 3, 4, 5, 6, 7, 8, 9, 10] as n (n)}
									<option value={n}>{n}</option>
								{/each}
							</select>
						</label>
					{/if}
				</div>
				<fieldset class="types">
					<legend>Colors</legend>
					<span class="segmented">
						{#each Object.entries(colorLabels[draft.type]) as [value, label] (value)}
							<label>
								<input type="radio" bind:group={draft.colors} {value} />
								<span>{label}</span>
							</label>
						{/each}
					</span>
				</fieldset>
			{/if}

			<fieldset class="icons">
				<legend>Icon</legend>
				<div class="icon-grid">
					{#each CHECK_ICONS as name (name)}
						{@const Icon = checkIcons[name]}
						{@const label = name.replaceAll('-', ' ')}
						<label class="icon-choice" title={label}>
							<input type="radio" bind:group={draft.icon} value={name} />
							<Icon aria-hidden="true" /><span class="visually-hidden">{label}</span>
						</label>
					{/each}
				</div>
			</fieldset>

			<div class="preview" role="status" aria-live="polite" aria-busy={previewing}>
				{#if previewProblem}
					<p class="problem">{previewProblem}</p>
				{:else if preview && !preview.items.length}
					<p class="note">
						No recent items to try it on yet: the gate hasn’t let any items with text through.
					</p>
				{:else if preview}
					{@const checked = preview.check}
					{@const Icon = checkIcons[checked.icon]}
					<p>
						How the AI answers on your {preview.items.length} newest items. It cost {usd(
							preview.costUsd
						)}.
					</p>
					<ul aria-label="Answers on recent items">
						{#each preview.items as item (item.itemId)}
							<li>
								{#if item.answer && shows(item.answer)}
									<span class="answer" style:color={answerColor(checked, item.answer)}
										><Icon aria-hidden="true" />{answerText(checked, item.answer)}</span
									>
								{:else if item.answer}
									<span class="answer none">Doesn’t apply</span>
								{:else}
									<span class="answer none">No answer</span>
								{/if}
								<span class="title">{item.title}</span>
								<span class="source">{item.sourceTitle}</span>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="note">
						The wording decides the result. Try the check on your newest items before you save it:
						about $0.0006, from your AI budget.
					</p>
				{/if}
			</div>

			<div class="actions">
				{#if !aiOff()}
					<Button type="button" variant="ghost" loading={previewing} onclick={tryIt}>
						{#snippet icon()}<FlaskConical />{/snippet}
						Try on recent items
					</Button>
				{/if}
				{#if editing}
					<Button type="button" variant="ghost" onclick={reset}>Cancel</Button>
				{/if}
				<Button variant="primary" loading={saving} disabled={!editing && list.length >= data.max}>
					{#snippet icon()}<Plus />{/snippet}
					{editing ? 'Save check' : 'Add check'}
				</Button>
			</div>
			{#if editing}
				<p class="note">
					Changing the question, its ends, levels or options drops the answers it gave so far. New
					items get the new question.
				</p>
			{/if}
		</form>
	</Card>

	<section class="list" aria-labelledby="{id}-yours">
		<h2 id="{id}-yours">Your checks</h2>
		<div role="status" class="notice">{notice}</div>
		{#if problem}<p role="alert">{problem}</p>{/if}

		{#if list.length}
			<ul class="checks">
				{#each list as check, index (check.id)}
					{@const Icon = checkIcons[check.icon]}
					{@const cost = costOf(check)}
					<li class={{ off: !check.enabled }} aria-label={check.name}>
						<div class="head">
							<Icon class="check-icon" aria-hidden="true" />
							<div class="text">
								<span class="name">{check.name}</span>
								<span class="description">{check.question}</span>
								<span class="meta">
									{describe(check)}{cost && check.enabled
										? ` · ${monthly(cost.usdPerMonth)} a month (${cost.tokensPerItem} tokens per item)`
										: ''}
								</span>
							</div>
							<span class="row-actions">
								<Button
									variant="ghost"
									size="sm"
									aria-label="Move {check.name} up"
									title="Up"
									disabled={index === 0}
									onclick={() => move(index, -1)}
								>
									{#snippet icon()}<ArrowUp />{/snippet}
								</Button>
								<Button
									variant="ghost"
									size="sm"
									aria-label="Move {check.name} down"
									title="Down"
									disabled={index === list.length - 1}
									onclick={() => move(index, 1)}
								>
									{#snippet icon()}<ArrowDown />{/snippet}
								</Button>
								<Button
									variant="ghost"
									size="sm"
									aria-label="Edit {check.name}"
									title="Edit"
									onclick={() => edit(check)}
								>
									{#snippet icon()}<Pencil />{/snippet}
								</Button>
								<Button
									variant="ghost"
									size="sm"
									aria-label="Delete {check.name}"
									title="Delete"
									onclick={() => {
										deleting = check;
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
							aria-label="{check.name} on"
							checked={check.enabled}
							onchange={(event) =>
								change(
									check,
									{ enabled: event.currentTarget.checked },
									event.currentTarget.checked
										? `“${check.name}” is on.`
										: `“${check.name}” is off. Cards hide its answers.`
								)}
						/>
					</li>
				{/each}
			</ul>
			<p class="note">
				Up to {data.max} checks. They ride in the call that judges every new item, so each costs only
				its own question: the estimates use your last 30 days. Items from before a check was added have
				no answer; <a href={resolve('/(app)/settings/executions')}>Run again</a> asks it for one
				item. Costs: <a href={resolve('/(app)/settings/costs')}>Settings → Costs</a>.
			</p>
		{:else}
			<p class="note">No checks yet. Add one above, or start from an idea.</p>
		{/if}
	</section>
</main>

<Dialog bind:open={deleteOpen} title="Delete the check “{deleting?.name}”?">
	<p>Its answers go with it, and cards no longer show its icon.</p>
	{#snippet actions()}
		<Button onclick={() => (deleteOpen = false)}>Cancel</Button>
		<Button variant="danger" onclick={remove}>Delete</Button>
	{/snippet}
</Dialog>

<style>
	.note,
	.description,
	.meta,
	.source {
		color: var(--ink-3);
		font-size: var(--text-sm);
		font-weight: var(--weight-regular);
	}

	.starters {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1) var(--space-2);
		margin-bottom: var(--space-4);
	}

	.editor {
		display: grid;
		gap: var(--space-4);
	}

	.row {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
		gap: var(--space-4);
	}

	label :is(input:not([type='radio']), select, textarea) {
		width: 100%;
	}

	fieldset {
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}

	legend {
		margin-bottom: var(--space-2);
		padding: 0;
	}

	.segmented {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 2px;
		padding: 2px;
		background: var(--night-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
	}

	.segmented label {
		position: relative;
		display: inline-flex;
	}

	.segmented input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}

	.segmented span {
		display: inline-flex;
		align-items: center;
		min-height: 2.25rem;
		padding: 0 var(--space-3);
		font-size: var(--text-sm);
		color: var(--ink-2);
		border-radius: calc(var(--radius-m) - 2px);
		cursor: pointer;
	}

	.segmented input:checked + span {
		color: var(--ink);
		background: var(--night-4);
	}

	.segmented input:focus-visible + span {
		outline: 2px solid var(--firefly-line);
		outline-offset: 1px;
	}

	.options {
		display: grid;
		gap: var(--space-2);
	}

	.option {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.grow {
		flex: 1;
	}

	.icon-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(var(--hit), 1fr));
		gap: var(--space-1);
	}

	.icon-choice {
		position: relative;
		display: grid;
		place-items: center;
		min-height: var(--hit);
		color: var(--ink-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		cursor: pointer;
	}

	.icon-choice input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}

	.icon-choice:has(input:checked) {
		color: var(--ink);
		background: var(--night-4);
		border-color: var(--line-strong);
	}

	.icon-choice:has(input:focus-visible) {
		outline: 2px solid var(--firefly-line);
		outline-offset: 1px;
	}

	.icon-choice :global(svg) {
		width: 1.125rem;
		height: 1.125rem;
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
		gap: var(--space-2);
		margin: var(--space-3) 0 0;
		padding: 0;
		list-style: none;
	}

	.preview li {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--space-2);
		min-width: 0;
	}

	.answer {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}

	.answer :global(svg) {
		width: 1rem;
		height: 1rem;
	}

	.answer.none {
		color: var(--ink-3);
		font-weight: var(--weight-regular);
	}

	.preview .title {
		overflow-wrap: anywhere;
	}

	.problem {
		color: var(--ember);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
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

	.checks {
		margin: 0;
		padding: 0;
		list-style: none;
		border-top: 1px solid var(--line-strong);
	}

	.checks li {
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

	.head :global(.check-icon) {
		flex: none;
		width: 1.25rem;
		height: 1.25rem;
		margin-top: 2px;
		color: var(--ink-2);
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

	.checks :global(.switch) {
		max-width: 12rem;
	}

	@media (max-width: 719px) {
		.head {
			flex-wrap: wrap;
		}

		.row-actions {
			width: 100%;
			justify-content: flex-end;
		}

		.actions {
			flex-direction: column-reverse;
		}

		.actions :global(.button) {
			width: 100%;
		}
	}
</style>
