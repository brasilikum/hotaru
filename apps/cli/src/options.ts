/** Reading option values (SI-559): each wrong one is a UsageError that says what fits. */
import { UsageError, type Context } from './types.ts';

export function noArgs(ctx: Context) {
	if (ctx.positionals.length) {
		throw new UsageError(`Unexpected "${ctx.positionals[0]}". See \`hotaru --help\`.`);
	}
}

export const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

export function int(value: unknown, name: string, min: number, max: number) {
	if (value === undefined) return undefined;
	const n = Number(value);
	if (!Number.isInteger(n) || n < min || n > max) {
		throw new UsageError(`--${name} takes a whole number from ${min} to ${max}.`);
	}
	return n;
}

export function share(value: unknown, name: string) {
	if (value === undefined) return undefined;
	const n = Number(value);
	if (!Number.isFinite(n) || n < 0 || n > 1) {
		throw new UsageError(`--${name} takes a number from 0 to 1, such as 0.6.`);
	}
	return n;
}

export function oneOf<T extends string>(name: string, value: unknown, options: readonly T[]): T {
	if (typeof value === 'string' && options.includes(value as T)) return value as T;
	throw new UsageError(`--${name} takes one of: ${options.join(', ')}.`);
}

/** A day (2026-11-01, midnight in your time zone) or a full ISO time, as ISO. */
export function date(value: unknown, name: string) {
	if (value === undefined) return undefined;
	const text = String(value);
	const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00` : text);
	if (Number.isNaN(parsed.getTime())) {
		throw new UsageError(`--${name} takes a date such as 2026-11-01, or an ISO time.`);
	}
	return parsed.toISOString();
}
