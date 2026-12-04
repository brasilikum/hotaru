// The SDK's copies of core's check constants (SI-567) stay in step, and every icon has a
// component.
import * as core from '@hotaru/core';
import * as sdk from '@hotaru/sdk';
import { describe, expect, it } from 'vitest';
import { checkIcons } from './icons.ts';

describe('check constants', () => {
	it('match between core and the SDK', () => {
		expect([...sdk.CHECK_ICONS]).toEqual([...core.CHECK_ICONS]);
		expect([...sdk.CHECK_TYPES]).toEqual([...core.CHECK_TYPES]);
		expect([...sdk.CHECK_COLORS]).toEqual([...core.CHECK_COLORS]);
		expect(sdk.CHECK_APPLIES_THRESHOLD).toBe(core.CHECK_APPLIES_THRESHOLD);
	});

	it('have a component for every icon', () => {
		expect(Object.keys(checkIcons)).toEqual([...core.CHECK_ICONS]);
		for (const component of Object.values(checkIcons)) expect(component).toBeTypeOf('function');
	});
});
