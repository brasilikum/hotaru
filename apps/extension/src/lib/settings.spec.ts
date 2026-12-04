import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
	hostPattern,
	instanceUrl,
	isInsecure,
	loadSettings,
	saveSettings,
	SettingsError
} from './settings.ts';

describe('instanceUrl', () => {
	it('adds https and drops the trailing slash, query and hash', () => {
		expect(instanceUrl(' hotaru.example.com/ ')).toBe('https://hotaru.example.com');
		expect(instanceUrl('https://hotaru.example.com/?a=1#x')).toBe('https://hotaru.example.com');
	});

	it('keeps a port, http and a path', () => {
		expect(instanceUrl('http://localhost:5173')).toBe('http://localhost:5173');
		expect(instanceUrl('https://example.com/hotaru/')).toBe('https://example.com/hotaru');
	});

	it('refuses what is not an http(s) address', () => {
		expect(() => instanceUrl('')).toThrow(SettingsError);
		expect(() => instanceUrl('ftp://example.com')).toThrow('https://');
		expect(() => instanceUrl('https://user:pw@example.com')).toThrow('password');
		expect(() => instanceUrl('http://exa mple.com')).toThrow(SettingsError);
	});
});

describe('hostPattern', () => {
	it('asks for the host without port or path, as Firefox needs', () => {
		expect(hostPattern('https://hotaru.example.com/sub')).toBe('https://hotaru.example.com/*');
		expect(hostPattern('http://localhost:5173')).toBe('http://localhost/*');
	});
});

describe('isInsecure', () => {
	it('warns about http, except to this machine', () => {
		expect(isInsecure('http://hotaru.lan')).toBe(true);
		expect(isInsecure('http://localhost:5173')).toBe(false);
		expect(isInsecure('https://hotaru.example.com')).toBe(false);
	});
});

describe('stored settings', () => {
	beforeEach(() => fakeBrowser.reset());

	it('are empty at first and merge what is saved', async () => {
		expect(await loadSettings()).toEqual({ url: '', token: '', badge: false });
		await saveSettings({ url: 'https://h.test', token: 'hotaru_x' });
		await saveSettings({ badge: true });
		expect(await loadSettings()).toEqual({ url: 'https://h.test', token: 'hotaru_x', badge: true });
	});

	it('live in storage.local, never storage.sync', async () => {
		await saveSettings({ token: 'hotaru_secret' });
		expect(await fakeBrowser.storage.sync.get(null)).toEqual({});
		expect(JSON.stringify(await fakeBrowser.storage.local.get(null))).toContain('hotaru_secret');
	});

	it('ignore stored values of the wrong kind', async () => {
		await fakeBrowser.storage.local.set({ settings: { url: 1, token: null, badge: 'yes' } });
		expect(await loadSettings()).toEqual({ url: '', token: '', badge: false });
	});
});
