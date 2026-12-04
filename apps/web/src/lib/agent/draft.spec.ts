import { describe, expect, it } from 'vitest';
import { keepDraft, readDraft } from './draft.ts';

function memory() {
	const items = new Map<string, string>();
	return {
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => void items.set(key, value),
		removeItem: (key: string) => void items.delete(key),
		items
	};
}

describe('chat draft', () => {
	it('keeps a message and gives it back', () => {
		const storage = memory();
		keepDraft('ada', 'Half a thought', storage);
		expect(readDraft('ada', storage)).toBe('Half a thought');
	});

	it('forgets an empty message', () => {
		const storage = memory();
		keepDraft('ada', 'Sent soon', storage);
		keepDraft('ada', '', storage);
		expect(storage.items.size).toBe(0);
		expect(readDraft('ada', storage)).toBe('');
	});

	it('keeps each user’s message apart', () => {
		const storage = memory();
		keepDraft('ada', 'Only for Ada', storage);
		expect(readDraft('grace', storage)).toBe('');
		expect(readDraft('ada', storage)).toBe('Only for Ada');
	});

	it('reads nothing without storage', () => {
		expect(readDraft('ada', undefined)).toBe('');
		expect(() => keepDraft('ada', 'text', undefined)).not.toThrow();
	});

	it('survives storage that throws', () => {
		const broken = {
			getItem: () => {
				throw new Error('SecurityError');
			},
			setItem: () => {
				throw new Error('QuotaExceededError');
			},
			removeItem: () => {}
		};
		expect(readDraft('ada', broken)).toBe('');
		expect(() => keepDraft('ada', 'text', broken)).not.toThrow();
	});
});
