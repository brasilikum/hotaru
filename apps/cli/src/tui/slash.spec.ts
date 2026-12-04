import { describe, expect, it } from 'vitest';
import { parse, parseLabels, rowNumbers, slashCompletion } from './slash.ts';

const signal = new AbortController().signal;
const suggest = (text: string) =>
	slashCompletion.getSuggestions([text], 0, text.length, { signal });

describe('slash commands (SI-560)', () => {
	it('tells commands from messages', () => {
		expect(parse('  ')).toEqual({ kind: 'empty' });
		expect(parse('What happened today?')).toEqual({
			kind: 'message',
			text: 'What happened today?'
		});
		expect(parse('//etc is a folder')).toEqual({ kind: 'message', text: '/etc is a folder' });
		expect(parse('/feed unread')).toEqual({ kind: 'command', name: 'feed', args: ['unread'] });
		expect(parse('/st 3 5')).toEqual({ kind: 'command', name: 'star', args: ['3', '5'] });
		expect(parse('/FEED')).toEqual({ kind: 'command', name: 'feed', args: [] });
		expect(parse('/nope')).toEqual({ kind: 'unknown', name: 'nope' });
	});

	it('reads row numbers, lists and ranges', () => {
		expect(rowNumbers(['3'], 10)).toEqual([2]);
		expect(rowNumbers(['3', '5'], 10)).toEqual([2, 4]);
		expect(rowNumbers(['2-4,7'], 10)).toEqual([1, 2, 3, 6]);
		expect(() => rowNumbers([], 10)).toThrow('Which rows?');
		expect(() => rowNumbers(['11'], 10)).toThrow('Rows go from 1 to 10.');
		expect(() => rowNumbers(['x'], 10)).toThrow('"x" isn\'t a row number.');
	});

	it('completes names, then their words', async () => {
		expect((await suggest('/th'))?.items.map((i) => i.value)).toEqual(['/theme ']);
		expect((await suggest('/theme d'))?.items).toEqual([{ value: 'day', label: 'day' }]);
		expect(await suggest('hello')).toBeNull();
		expect(await suggest('/more ')).toBeNull();
		// Done words leave Enter to run the command.
		expect(await suggest('/theme day')).toBeNull();
		expect(await suggest('/more')).toBeNull();
		expect(await suggest('/label 3 facts')).toBeNull();
	});

	it('puts the completion in place of what was typed', () => {
		const done = slashCompletion.applyCompletion(
			['/theme d'],
			0,
			8,
			{ value: 'day', label: 'day' },
			'd'
		);
		expect(done).toEqual({ lines: ['/theme day'], cursorLine: 0, cursorCol: 10 });
	});

	it('reads labels: the named ones on, none for none', () => {
		expect(parseLabels(['hype', 'signal'])).toEqual(['signal', 'hype']);
		expect(parseLabels(['signal,facts'])).toEqual(['signal', 'facts']);
		expect(parseLabels(['none'])).toEqual([]);
		expect(() => parseLabels([])).toThrow('Which labels?');
		expect(() => parseLabels(['spicy'])).toThrow('"spicy" isn\'t a label.');
		expect(parse('/label 3 signal')).toEqual({
			kind: 'command',
			name: 'label',
			args: ['3', 'signal']
		});
	});
});
