/** About this many characters make a paragraph of a transcript. */
const PARAGRAPH_CHARS = 500;

/**
 * A transcript in paragraphs, for reading. YouTube's captions come as one long run of text
 * (feeds/transcript.ts joins their lines), so this breaks it after the sentence that passes
 * about 500 characters. Automatic captions often have no punctuation, and Japanese or Chinese no
 * spaces: such a run is cut at the next space after 500 characters, or at 500 when it has none.
 */
export function transcriptParagraphs(text: string): string[] {
	const sentences = text
		.replace(/\s+/g, ' ')
		.trim()
		.split(/(?<=[.!?。！？])\s*/u)
		.filter(Boolean)
		.flatMap(cut);
	const paragraphs: string[] = [];
	let current = '';
	for (const sentence of sentences) {
		current = current ? `${current}${joiner(current)}${sentence}` : sentence;
		if (current.length >= PARAGRAPH_CHARS) {
			paragraphs.push(current);
			current = '';
		}
	}
	if (current) paragraphs.push(current);
	return paragraphs;
}

/** A space between sentences, except after CJK punctuation, which has none. */
const joiner = (before: string) => (/[。！？]$/u.test(before) ? '' : ' ');

/** A sentence longer than a paragraph, in pieces of about PARAGRAPH_CHARS. */
function cut(sentence: string): string[] {
	const pieces: string[] = [];
	let rest = sentence;
	while (rest.length > PARAGRAPH_CHARS * 1.5) {
		const space = rest.indexOf(' ', PARAGRAPH_CHARS);
		const at = space === -1 || space > PARAGRAPH_CHARS * 1.5 ? PARAGRAPH_CHARS : space;
		pieces.push(rest.slice(0, at).trim());
		rest = rest.slice(at).trim();
	}
	if (rest) pieces.push(rest);
	return pieces;
}
