import { stripTerminalSequences } from '@earendil-works/pi-tui';
import type { ChatResponse } from '@hotaru/sdk';
import { describe, expect, it, vi } from 'vitest';
import { ApprovalPanel, ChatView, toolLabel, type Approval } from './chat.ts';
import { createTheme } from './theme.ts';

const theme = createTheme({ scheme: 'night', background: 'solid', mode: 'truecolor' });
const at = '2026-11-21T12:00:00.000Z';
const text = (lines: string[]) => lines.map((l) => stripTerminalSequences(l).trimEnd()).join('\n');

const chat = (over: Partial<ChatResponse> = {}): ChatResponse => ({
	messages: [],
	busy: false,
	pending: null,
	failure: null,
	actions: [],
	...over
});

describe('the agent chat (SI-560)', () => {
	it('names tools for people', () => {
		expect(toolLabel('update_keyword')).toBe('Update keyword');
		expect(toolLabel('')).toBe('Tool');
	});

	it('shows the conversation: you, the agent, tools and your decisions', () => {
		const view = new ChatView({
			theme,
			error: null,
			chat: chat({
				messages: [
					{
						id: 1,
						role: 'user',
						text: '> Item i1: “Fireflies at dusk” (Night Notes)\nWhat is this about?',
						at,
						quotes: [{ itemId: 'i1', title: 'Fireflies at dusk', source: 'Night Notes' }]
					},
					{ id: 2, role: 'tool', text: 'ok', at, tool: 'get_item' },
					{ id: 3, role: 'tool', text: 'Not found', at, tool: 'get_story', isError: true },
					{ id: 4, role: 'assistant', text: 'It is about **fireflies**.', at },
					{ id: 5, role: 'event', text: 'You cancelled: Delete the keyword Night.', at }
				]
			})
		});
		const shown = text(view.render(100));
		expect(shown).toContain('You');
		expect(shown).toContain('↳ Fireflies at dusk · Night Notes');
		expect(shown).toContain('What is this about?');
		// The quote line the server writes into the text shows once, as the quote.
		expect(shown).not.toContain('> Item i1');
		expect(shown).toMatch(/· Get item\n +· Get story: Not found/);
		expect(shown).toContain('It is about fireflies.');
		expect(shown).toContain('You cancelled: Delete the keyword Night.');
	});

	it('shows the answer while it is written, and a failure', () => {
		const writing = new ChatView({
			theme,
			error: null,
			chat: chat({ busy: true, pending: 'Look' })
		});
		expect(text(writing.render(80))).toMatch(/Agent\n +Look\n +Writing…/);
		const failed = new ChatView({
			theme,
			error: null,
			chat: chat({
				messages: [{ id: 1, role: 'user', text: 'Hi', at }],
				failure: 'Over the budget'
			})
		});
		expect(text(failed.render(80))).toContain('No answer: Over the budget');
	});

	it('says how to start, and when changes wait', () => {
		expect(text(new ChatView({ theme, error: null, chat: chat() }).render(80))).toContain(
			'Ask the agent about your stream'
		);
		const waiting = chat({
			messages: [{ id: 1, role: 'user', text: 'Delete it', at }],
			actions: [
				{ id: 'a1', tool: 'delete_keyword', summary: 'Delete the keyword Night', createdAt: at }
			]
		});
		expect(text(new ChatView({ theme, error: null, chat: waiting }).render(80))).toContain(
			'A change waits for you: /changes'
		);
	});
});

describe('the approvals panel (SI-560)', () => {
	const approvals: Approval[] = [
		{ id: 'a1', tool: 'delete_keyword', summary: 'Delete the keyword Night' },
		{ id: 'a2', tool: 'delete_source', summary: 'Unfollow Night Notes' }
	];

	it('lists the changes with confirm as its one primary', () => {
		const panel = new ApprovalPanel(
			() => theme,
			() => approvals
		);
		const lines = panel.render(60);
		const shown = text(lines);
		expect(shown).toContain('The agent asks for 2 changes');
		expect(shown).toContain('Delete the keyword Night');
		expect(shown).toContain('Delete keyword');
		expect(shown).toContain('y Confirm');
		// The firefly fill, once.
		expect(lines.join('').match(/48;2;216;242;106m/g)).toHaveLength(1);
		for (const line of lines) expect(stripTerminalSequences(line).length).toBe(60);
	});

	it('confirms, cancels and chooses with keys', () => {
		const panel = new ApprovalPanel(
			() => theme,
			() => approvals
		);
		const decide = vi.fn();
		const close = vi.fn();
		panel.onDecide = decide;
		panel.onClose = close;
		panel.handleInput('y');
		panel.handleInput('j');
		panel.handleInput('n');
		panel.handleInput('\x1b');
		expect(decide.mock.calls).toEqual([
			[approvals[0], 'confirm'],
			[approvals[1], 'cancel']
		]);
		expect(close).toHaveBeenCalledOnce();
		panel.busy = true;
		panel.handleInput('y');
		expect(decide).toHaveBeenCalledTimes(2);
	});
});
