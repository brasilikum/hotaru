import { describe, expect, it } from 'vitest';
import { transcriptParagraphs } from './transcript.ts';

describe('transcriptParagraphs', () => {
	it('keeps a short transcript as one paragraph', () => {
		expect(transcriptParagraphs('  Hello   there. How are you? ')).toEqual([
			'Hello there. How are you?'
		]);
	});

	it('breaks after the sentence that passes about 500 characters', () => {
		const sentence = 'This sentence is exactly fifty characters long ok. ';
		const paragraphs = transcriptParagraphs(sentence.repeat(25));
		expect(paragraphs).toHaveLength(3);
		expect(paragraphs[0]).toBe(sentence.repeat(10).trim());
		expect(paragraphs.join(' ')).toBe(sentence.repeat(25).trim());
	});

	it('cuts automatic captions without punctuation at a space', () => {
		const words = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
		const paragraphs = transcriptParagraphs(words);
		expect(paragraphs.length).toBeGreaterThan(3);
		expect(paragraphs.every((p) => !p.startsWith(' ') && p.length < 760)).toBe(true);
		expect(paragraphs.join(' ')).toBe(words);
	});

	it('cuts Japanese without spaces, and joins its sentences without one', () => {
		expect(transcriptParagraphs('こんにちは。元気ですか？')).toEqual(['こんにちは。元気ですか？']);
		const long = 'あ'.repeat(1600);
		const paragraphs = transcriptParagraphs(long);
		expect(paragraphs.join('')).toBe(long);
		expect(paragraphs.every((p) => p.length <= 750)).toBe(true);
	});

	it('gives nothing for an empty transcript', () => {
		expect(transcriptParagraphs('   ')).toEqual([]);
	});
});
