/**
 * The user's checks (SI-567) for the components under the (app) layout, which loads them: cards
 * in the stream, search and the reader show their answers. docs/checks.md
 */
import type { Check } from '@hotaru/sdk';
import { getContext, setContext } from 'svelte';

const KEY = Symbol('checks');

/** Call in the layout with a getter, so a change in the settings shows at once. */
export const setChecks = (get: () => Check[]) => setContext(KEY, get);

/** The user's checks, in their order. Empty outside the (app) layout. */
export const checks = (): (() => Check[]) => getContext(KEY) ?? (() => []);
