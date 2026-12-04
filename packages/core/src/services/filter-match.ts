// Matching a filter rule's words (SI-554): whole words, in any case, so "AI" mutes "AI news" but
// not "said". The database calls it as mute_match(text, phrase) (db/client.ts).

const patterns = new Map<string, RegExp>();
/** Phrases in use at once are a few per rule; more than this is a leak, so start over. */
const MAX_PATTERNS = 1000;

function pattern(phrase: string): RegExp {
	let found = patterns.get(phrase);
	if (!found) {
		if (patterns.size >= MAX_PATTERNS) patterns.clear();
		const words = phrase
			.trim()
			.split(/\s+/u)
			.map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
		// Not inside a longer word on either side; any space between the words.
		found = new RegExp(`(?<![\\p{L}\\p{N}])${words.join('\\s+')}(?![\\p{L}\\p{N}])`, 'iu');
		patterns.set(phrase, found);
	}
	return found;
}

/** Whether `text` has `phrase` as whole words, in any case. An empty phrase matches nothing. */
export function matchesPhrase(text: string | null | undefined, phrase: string): boolean {
	if (!text || !phrase.trim()) return false;
	return pattern(phrase).test(text);
}
