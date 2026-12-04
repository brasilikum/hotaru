import type { Check } from '@hotaru/sdk';
import { describe, expect, it } from 'vitest';
import { answerColor, answerText, shows } from './answers.ts';

const base = {
	id: 'c',
	name: 'C',
	icon: 'scale',
	question: 'Q?',
	enabled: true,
	position: 0,
	createdAt: '',
	updatedAt: ''
} as const;
const scale: Check = {
	...base,
	type: 'scale',
	low: 'Left',
	high: 'Right',
	levels: 5,
	options: null,
	scaleLabels: ['Clearly “Left”', 'Mostly “Left”', 'Balanced', 'Mostly “Right”', 'Clearly “Right”'],
	colors: 'sides'
};
const yesno: Check = {
	...base,
	type: 'yesno',
	low: 'No',
	high: 'Yes',
	levels: null,
	options: null,
	scaleLabels: null,
	colors: 'low_good'
};
const choice: Check = {
	...base,
	type: 'choice',
	low: null,
	high: null,
	levels: null,
	options: ['Optimists', 'Skeptics'],
	scaleLabels: null,
	colors: 'sides'
};
const answer = (value: number, choice: number | null = null) => ({
	checkId: 'c',
	applies: 0.9,
	value,
	choice
});

describe('check answers on cards', () => {
	it('reads as words with the exact value', () => {
		expect(answerText(scale, answer(0.25))).toBe('Mostly “Left” · 25 of 100');
		expect(answerText(yesno, answer(0.92))).toBe('Yes · 92 % Yes');
		expect(answerText(yesno, answer(0.08))).toBe('No · 8 % Yes');
		expect(answerText(choice, answer(0.8, 1))).toBe('Skeptics · 80 %');
	});

	it('hides answers where the check doesn’t apply', () => {
		expect(shows({ applies: null })).toBe(true);
		expect(shows({ applies: 0.49 })).toBe(false);
	});

	it('colors two sides around a neutral middle, and good and bad ends', () => {
		expect(answerColor(scale, answer(0.5))).toContain('var(--chart-3) 0%');
		expect(answerColor(scale, answer(0))).toContain('var(--chart-2) 100%');
		expect(answerColor(scale, answer(1))).toContain('var(--chart-3) 100%');
		// low_good: a yes (sponsored) is the bad end.
		expect(answerColor(yesno, answer(1))).toContain('var(--chart-3) 100%');
		expect(answerColor(yesno, answer(0))).toContain('var(--chart-1) 100%');
		expect(answerColor(choice, answer(0.8, 1))).toBe('var(--chart-3)');
	});
});
