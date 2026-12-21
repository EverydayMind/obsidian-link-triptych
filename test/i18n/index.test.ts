import { expect, it } from 'vitest';
import { en } from '../../src/i18n/en';
import { ko } from '../../src/i18n/ko';
import { createTranslator, type MessageKey } from '../../src/i18n';

const keys = Object.keys(en) as MessageKey[];

function placeholders(message: string): Set<string> {
	return new Set(Array.from(message.matchAll(/\{(\w+)\}/g), (match) => match[1]!));
}

it('keeps identical keys and placeholder names in both dictionaries', () => {
	expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort());
	for (const key of keys) expect(placeholders(ko[key]), key).toEqual(placeholders(en[key]));
});

it('provides nonempty Korean messages containing Hangul', () => {
	const properNames: readonly MessageKey[] = [];
	for (const key of keys) {
		expect(ko[key].trim(), key).not.toBe('');
		if (!properNames.includes(key)) expect(ko[key], key).toMatch(/[가-힣]/);
	}
});

it.each([
	['ko', '백링크'],
	['ko-KR', '백링크'],
	['KO', '백링크'],
	['Ko-kr', '백링크'],
	['en-GB', 'Backlinks'],
	['fr', 'Backlinks'],
	['kok', 'Backlinks'],
])('selects the right dictionary for %s', (language, expected) => {
	expect(createTranslator(language)('backlinksTitle')).toBe(expected);
});

it('substitutes numeric and string values literally and preserves missing variables', () => {
	const english = createTranslator('en-GB');
	const korean = createTranslator('ko-KR');
	expect(english('commandToggle')).toBe('Toggle in current tab');
	expect(english('commandResync')).toBe('Re-sync side panes');
	expect(english('moreCards', { count: 0 })).toBe('+0 more');
	expect(korean('moreCards', { count: 12 })).toBe('+12개 더');
	expect(english('occurrenceTooltip', { line: '$&' })).toBe('Line $&');
	expect(english('occurrenceTooltip', { count: 3 })).toBe('Line {line}');
	expect(korean('occurrenceTooltip')).toBe('{line}번 줄');
});

it('falls back to English for an empty Korean message', () => {
	const original = ko.cardCount;
	try {
		ko.cardCount = '';
		expect(createTranslator('ko')('cardCount', { count: 5 })).toBe('5');
	} finally {
		ko.cardCount = original;
	}
});
