/**
 * What the extension needs to know: your Hotaru's address, an API token, and whether to count
 * feeds on every page. Kept in storage.local, never storage.sync, so the token stays on this
 * machine.
 */
import { browser } from 'wxt/browser';

export interface Settings {
	/** The instance's address without a trailing slash: https://hotaru.example.com */
	url: string;
	token: string;
	/** Count the feeds of every page on the toolbar icon. Needs access to all sites. */
	badge: boolean;
}

export const EMPTY_SETTINGS: Settings = { url: '', token: '', badge: false };

const KEY = 'settings';

export async function loadSettings(): Promise<Settings> {
	const stored: unknown = (await browser.storage.local.get(KEY))[KEY];
	if (!stored || typeof stored !== 'object') return { ...EMPTY_SETTINGS };
	const { url, token, badge } = stored as Record<string, unknown>;
	return {
		url: typeof url === 'string' ? url : '',
		token: typeof token === 'string' ? token : '',
		badge: badge === true
	};
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
	const next = { ...(await loadSettings()), ...patch };
	await browser.storage.local.set({ [KEY]: next });
	return next;
}

export class SettingsError extends Error {
	override name = 'SettingsError';
}

/**
 * The instance address as typed, made whole: "hotaru.example.com/" → "https://hotaru.example.com".
 * A path stays, for a Hotaru served under one. Throws SettingsError for anything that isn't an
 * http(s) address.
 */
export function instanceUrl(input: string): string {
	let text = input.trim();
	if (!text) throw new SettingsError('Enter the address of your Hotaru.');
	if (!/^[a-z][a-z\d+.-]*:\/\//i.test(text)) text = `https://${text}`;
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		throw new SettingsError('That isn’t an address. Try https://hotaru.example.com.');
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new SettingsError('Use an https:// address.');
	}
	if (url.username || url.password) {
		throw new SettingsError('Leave the user name and password out of the address.');
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Whether the token would travel unencrypted: http to a machine other than this one. */
export function isInsecure(instance: string): boolean {
	const { protocol, hostname } = new URL(instance);
	return protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

/**
 * The host permission for the instance. Match patterns have no port, and Firefox refuses one, so
 * a local instance on :5173 asks for all of localhost.
 */
export function hostPattern(instance: string): string {
	const { protocol, hostname } = new URL(instance);
	return `${protocol}//${hostname}/*`;
}

/** Every site: for the badge on every page. */
export const ALL_SITES = '<all_urls>';
