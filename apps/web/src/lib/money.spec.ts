import { describe, expect, it } from 'vitest';
import { usd } from './money.ts';

describe('usd', () => {
	it('writes cents for amounts from a cent up', () => {
		expect(usd(0)).toBe('$0.00');
		expect(usd(0.4)).toBe('$0.40');
		expect(usd(12.345)).toBe('$12.35');
	});

	it('keeps two significant digits below a cent', () => {
		expect(usd(0.0031)).toBe('$0.0031');
		expect(usd(0.000055)).toBe('$0.000055');
		expect(usd(0.009)).toBe('$0.0090');
	});
});
