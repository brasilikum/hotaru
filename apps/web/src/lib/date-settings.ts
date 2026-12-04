/**
 * The user's date settings for the components under the (app) layout. The layout sets them
 * from its page data, so the server and the browser format dates the same way.
 */
import { getContext, setContext } from 'svelte';
import type { DateSettings } from './dates.ts';

const KEY = Symbol('date-settings');

/** The cookie that tells the server the browser's time zone. */
export const TIME_ZONE_COOKIE = 'hotaru-tz';

/** Call in the layout with a getter, so the settings stay reactive. */
export const setDateSettings = (get: () => DateSettings) => setContext(KEY, get);

/** A getter for the current date settings. Call it where the date is formatted. */
export const dateSettings = (): (() => DateSettings) => getContext(KEY);
