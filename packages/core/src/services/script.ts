// What the writing system of a text says about its language: a hint for which caption track of a
// video to read, and a check that a summary came back in the language it was asked for. Scripts
// only: German and English look alike here, Korean and German don't. docs/summaries.md

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

const LETTER = /\p{L}/gu;
const LATIN = /\p{Script=Latin}/gu;
const HAN = /\p{Script=Han}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HANGUL = /\p{Script=Hangul}/gu;

/** Scripts that name one language, in the order they are checked. Kana before Han: Japanese has both. */
const SCRIPT_LANGUAGES: [RegExp, string][] = [
	[HANGUL, 'ko'],
	[KANA, 'ja'],
	[HAN, 'zh'],
	[/\p{Script=Greek}/gu, 'el'],
	[/\p{Script=Hebrew}/gu, 'he'],
	[/\p{Script=Thai}/gu, 'th']
];

/**
 * The language a text's script points to, such as `ko` for a title with Hangul in it, even when
 * it also has an English translation. Undefined for Latin text and for scripts several languages
 * share (Cyrillic, Arabic): they don't say which.
 */
export function scriptLanguage(text: string): string | undefined {
	return SCRIPT_LANGUAGES.find(([pattern]) => count(text, pattern) >= 2)?.[1];
}

/**
 * Whether a text can be in a language, by its script: mostly Latin letters for `en`, `de` and
 * the other Latin languages, Kana for Japanese, Han without Kana for Chinese, Hangul for
 * Korean. A few names in another script are fine. True for languages it can't tell.
 */
export function writtenIn(text: string, language: string): boolean {
	const letters = count(text, LETTER);
	if (!letters) return true;
	const share = (pattern: RegExp) => count(text, pattern) / letters;
	switch (language) {
		case 'ja':
			return share(KANA) > 0 && share(HAN) + share(KANA) >= 0.5;
		case 'zh':
			return share(HAN) >= 0.5 && share(KANA) < 0.02;
		case 'ko':
			return share(HANGUL) >= 0.5;
		case 'en':
		case 'de':
		case 'fr':
		case 'es':
		case 'it':
		case 'pt':
		case 'nl':
		case 'sv':
		case 'pl':
			return share(LATIN) >= 0.8;
		default:
			return true;
	}
}
