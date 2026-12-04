<!--
	A pinned view (SI-548) with today's items. Edit changes its title and what its card lists find,
	with a preview as you go; Unpin removes it. docs/views.md
-->
<script lang="ts">
	import { HotaruApiError, type ResolvedView, type ViewSpec } from '@hotaru/sdk';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { Check, Pencil, PinOff } from '@lucide/svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { draftOf, specOf } from '#lib/views/edit.ts';
	import ViewCanvas from '#lib/views/ViewCanvas.svelte';
	import ViewEditor from '#lib/views/ViewEditor.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let removing = $state(false);
	let problem = $state('');

	/** What the server said is wrong: every problem of a spec, or its message. */
	function problemsOf(e: unknown, fallback: string): string {
		if (!(e instanceof HotaruApiError)) return fallback;
		const body = e.body as { problems?: string[] } | undefined;
		return body?.problems?.length ? body.problems.join('; ') : (e.detail ?? e.message);
	}

	async function unpin() {
		removing = true;
		problem = '';
		try {
			await api.deleteView(data.id);
			await goto(resolve('/(app)/views'));
		} catch (e) {
			problem = problemsOf(e, 'Couldn’t unpin it. Check the connection and try again.');
		} finally {
			removing = false;
		}
	}

	// Editing: a draft of the spec, previewed a moment after each change.
	let draft = $state<ViewSpec | null>(null);
	let preview = $state<ResolvedView | null>(null);
	let previewProblem = $state('');
	let saving = $state(false);

	function edit() {
		if (!data.spec) return;
		draft = draftOf(data.spec, data.title);
		preview = data.view;
		problem = '';
	}

	function cancel() {
		draft = null;
		preview = null;
		previewProblem = '';
	}

	$effect(() => {
		if (!draft) return;
		const spec = specOf(draft);
		let current = true;
		const timer = setTimeout(async () => {
			try {
				const view = await api.resolveView(spec);
				if (current) {
					preview = view;
					previewProblem = '';
				}
			} catch (e) {
				if (current) previewProblem = problemsOf(e, 'Couldn’t preview it. Try again.');
			}
		}, 300);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	});

	async function save() {
		if (!draft) return;
		saving = true;
		problem = '';
		try {
			const spec = specOf(draft);
			await api.updateView(data.id, { title: spec.title, spec });
			await invalidateAll();
			cancel();
		} catch (e) {
			problem = problemsOf(e, 'Couldn’t save it. Check the connection and try again.');
		} finally {
			saving = false;
		}
	}
</script>

<svelte:head><title>{data.title} · Hotaru</title></svelte:head>

<ViewCanvas
	view={draft ? preview : data.view}
	problems={data.problems}
	title={draft?.title.trim() || data.title}
>
	{#snippet note()}
		<p class="note">
			{#if draft}
				Preview: not saved yet.
			{:else}
				Pinned. <a href={resolve('/(app)/views')}>All views</a>
			{/if}
		</p>
		{#if problem}<p class="problem" role="alert">{problem}</p>{/if}
	{/snippet}
	{#snippet actions()}
		{#if draft}
			<Button variant="ghost" size="sm" onclick={cancel}>Cancel</Button>
			<Button
				variant="primary"
				size="sm"
				loading={saving}
				disabled={!draft.title.trim() || Boolean(previewProblem)}
				onclick={save}
			>
				{#snippet icon()}<Check />{/snippet}
				Save
			</Button>
		{:else}
			{#if data.spec}
				<Button variant="ghost" size="sm" onclick={edit}>
					{#snippet icon()}<Pencil />{/snippet}
					Edit
				</Button>
			{/if}
			<Button variant="ghost" size="sm" loading={removing} onclick={unpin}>
				{#snippet icon()}<PinOff />{/snippet}
				Unpin
			</Button>
		{/if}
	{/snippet}
	{#snippet editor()}
		{#if draft}
			<ViewEditor bind:draft tags={data.tags} topics={data.topics} keywords={data.keywords} />
			{#if previewProblem}<p class="problem" role="alert">{previewProblem}</p>{/if}
		{/if}
	{/snippet}
</ViewCanvas>

<style>
	.note,
	.problem {
		margin: var(--space-1) 0 0;
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.note a {
		color: var(--ink-2);
	}

	.problem {
		color: var(--ember);
	}
</style>
