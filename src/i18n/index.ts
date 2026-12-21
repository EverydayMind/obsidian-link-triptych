import { en } from './en';
import { ko } from './ko';

export type MessageKey = keyof typeof en;

export function createTranslator(language: string): (key: MessageKey, vars?: Record<string, string | number>) => string {
	const normalized = language.toLowerCase();
	const messages = normalized === 'ko' || normalized.startsWith('ko-') ? ko : en;
	return (key, vars) => (messages[key] || en[key]).replace(/\{(\w+)\}/g, (placeholder: string, name: string) => {
		if (!vars || !Object.hasOwn(vars, name)) return placeholder;
		return String(vars[name]);
	});
}
