import { describe, expect, it } from 'vitest';
import { scriptLanguage, writtenIn } from './script.ts';

describe('scriptLanguage', () => {
	it('names the language a title’s script points to, also next to an English one', () => {
		expect(scriptLanguage('다시 여행 - 김해 편 ep2. Journey Again(Gimhae city ep.2)')).toBe('ko');
		expect(scriptLanguage('東京の夜を歩く')).toBe('ja');
		expect(scriptLanguage('智利圣地亚哥的灵曦堂')).toBe('zh');
	});

	it('says nothing for Latin text or scripts several languages share', () => {
		expect(scriptLanguage('Holding Light: The Bahá’í Temple of South America')).toBeUndefined();
		expect(scriptLanguage('Новости дня')).toBeUndefined();
		expect(scriptLanguage('رحلة من جديد')).toBeUndefined();
		expect(scriptLanguage('')).toBeUndefined();
	});
});

describe('writtenIn', () => {
	it('accepts a summary in the script of its language, with a few names in another', () => {
		expect(writtenIn('Der Tempel in Santiago wird zehn Jahre alt.', 'de')).toBe(true);
		expect(writtenIn('MayTree (메이트리) fährt Draisine in Gimhae.', 'de')).toBe(true);
		expect(writtenIn('智利圣地亚哥的灵曦堂于2016年开放。', 'zh')).toBe(true);
		expect(writtenIn('東京の夜を歩く番組です。', 'ja')).toBe(true);
		expect(writtenIn('김해 여행은 정말 재미있다.', 'ko')).toBe(true);
	});

	it('rejects a summary in another script', () => {
		expect(writtenIn('智利圣地亚哥的南美洲巴哈伊灵曦堂于2016年向公众开放。', 'de')).toBe(false);
		expect(writtenIn('يزور فريق برنامج رحلة من جديد مدينة غيمهاي.', 'de')).toBe(false);
		expect(writtenIn('The temple opened in 2016.', 'ko')).toBe(false);
		// Chinese has no Kana, Japanese always has some.
		expect(writtenIn('東京の夜を歩く番組です。', 'zh')).toBe(false);
		expect(writtenIn('智利圣地亚哥的灵曦堂于2016年开放。', 'ja')).toBe(false);
	});

	it('can’t tell languages that share a script, nor a text without letters', () => {
		expect(writtenIn('The temple opened in 2016.', 'de')).toBe(true);
		expect(writtenIn('2016 – 2026', 'de')).toBe(true);
	});
});
