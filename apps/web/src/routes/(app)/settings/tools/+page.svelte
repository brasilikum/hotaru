<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import { api } from '#lib/stream/stream.svelte.ts';
	import { Submission } from '#lib/submit.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** Confirm, cancel or undo, through /api/v1/agent/actions: the pressed button says which. */
	const decision = new Submission();
	function decide(event: SubmitEvent) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget as HTMLFormElement, event.submitter);
		void decision.run(async () => {
			await api.decideAgentAction(
				String(fields.get('id')),
				fields.get('action') as 'confirm' | 'cancel' | 'undo'
			);
			return true;
		});
	}

	const KIND = { read: 'Looks up', write: 'Changes', destructive: 'Asks first' } as const;
	const STATUS = {
		pending: 'Waiting for you',
		applied: 'Done',
		cancelled: 'Cancelled',
		undone: 'Undone',
		failed: 'Failed'
	} as const;
	const when = (date: Date) =>
		date.toLocaleString('en', {
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit'
		});
	const label = (name: string) =>
		name.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());
</script>

<svelte:head>
	<title>Tools · Hotaru</title>
</svelte:head>

<main>
	<header class="page-head">
		<h1>Tools</h1>
		<p class="lede">
			What the agent can do for you in the chat (press <kbd>a</kbd>). It looks things up, and
			changes keywords, sources and filters when you ask. Every change is listed below and can be
			undone. Deleting something waits until you confirm it.
		</p>
	</header>

	<section aria-labelledby="changes">
		<h2 id="changes">Changes by the agent</h2>
		{#if decision.message}<p role="alert" class="error">
				{decision.message}
			</p>{/if}
		{#if data.actions.length}
			<ul class="changes">
				{#each data.actions as action (action.id)}
					<li class={action.status}>
						<span class="text">{action.summary}</span>
						<span class="note"
							>{STATUS[action.status]} · {label(action.tool)} · {when(
								action.decidedAt ?? action.createdAt
							)}{#if action.error}
								· {action.error}{/if}</span
						>
						{#if action.status === 'pending' || action.undoable}
							<form onsubmit={decide} class="buttons">
								<input type="hidden" name="id" value={action.id} />
								{#if action.status === 'pending'}
									<Button size="sm" variant="primary" name="action" value="confirm">Confirm</Button>
									<Button size="sm" variant="ghost" name="action" value="cancel">Cancel</Button>
								{:else}
									<Button size="sm" variant="ghost" name="action" value="undo">Undo</Button>
								{/if}
							</form>
						{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="note">No changes yet. Ask the agent, for example “more about Gemini”.</p>
		{/if}
	</section>

	<section aria-labelledby="tools">
		<h2 id="tools">The agent’s tools</h2>
		<ul class="tools">
			{#each data.tools as tool (tool.name)}
				<li>
					<span class="name"><code>{tool.name}</code></span>
					<span class={['kind', tool.kind]}>{KIND[tool.kind]}</span>
					<p>{tool.description}</p>
				</li>
			{/each}
		</ul>
	</section>
</main>

<style>
	main {
		display: grid;
		gap: var(--space-6);
	}

	h2 {
		margin-bottom: var(--space-3);
	}

	.note {
		color: var(--ink-3);
		font-size: var(--text-sm);
	}

	.error {
		color: var(--ember);
	}

	.changes,
	.tools {
		display: grid;
		gap: var(--space-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.changes li {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 2px var(--space-3);
		padding-bottom: var(--space-3);
		border-bottom: 1px solid var(--line);
	}

	.changes .text {
		font-weight: var(--weight-medium);
		font-variant-numeric: tabular-nums;
	}

	.changes .note {
		grid-column: 1;
	}

	.buttons {
		grid-column: 2;
		grid-row: 1 / span 2;
		display: flex;
		gap: var(--space-2);
	}

	.undone .text,
	.cancelled .text {
		color: var(--ink-3);
		text-decoration: line-through;
	}

	.failed .note {
		color: var(--ember);
	}

	.tools li {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: baseline;
		gap: var(--space-1) var(--space-3);
		padding-bottom: var(--space-3);
		border-bottom: 1px solid var(--line);
	}

	.tools p {
		grid-column: 1 / -1;
		margin: 0;
		color: var(--ink-2);
		font-size: var(--text-sm);
	}

	.kind {
		justify-self: start;
		padding: 0 var(--space-2);
		color: var(--ink-3);
		font-size: var(--text-xs);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius-full);
	}

	.kind.write {
		/* --firefly-ink is the text on a firefly fill; on the dark card it would vanish. */
		color: var(--firefly-line);
		border-color: var(--firefly-line);
	}

	.kind.destructive {
		color: var(--ember);
		border-color: var(--ember);
	}
</style>
