/**
 * The count on the toolbar icon. Without access to all sites it appears when you open the popup;
 * with it (an opt-in in the settings), a small script counts the feeds on every page.
 */
import { browser } from 'wxt/browser';
import { feedLinks, type RawLink } from './feed-links.ts';
import { ALL_SITES, loadSettings } from './settings.ts';

export const BADGE_SCRIPT_ID = 'hotaru-feed-count';

/** Shows how many feeds a tab's page announces; nothing for none. */
export async function showCount(tabId: number, links: readonly RawLink[]): Promise<number> {
	const count = feedLinks(links).length;
	await browser.action.setBadgeText({ tabId, text: count ? String(count) : '' });
	return count;
}

/** The badge's colors: the firefly light on night ink, as in the app. */
export async function styleBadge(): Promise<void> {
	await browser.action.setBadgeBackgroundColor({ color: '#d8f26a' });
	await browser.action.setBadgeTextColor?.({ color: '#0b1020' });
}

/**
 * Registers the counting script when the settings want it and every site is allowed; removes it
 * otherwise. Run at install, at startup, and whenever the setting or the permission changes.
 */
export async function syncBadgeScript(): Promise<{ registered: boolean }> {
	const settings = await loadSettings();
	const allowed = await browser.permissions.contains({ origins: [ALL_SITES] });
	const want = settings.badge && allowed;
	const existing = await browser.scripting.getRegisteredContentScripts({ ids: [BADGE_SCRIPT_ID] });
	if (want && !existing.length) {
		await browser.scripting.registerContentScripts([
			{
				id: BADGE_SCRIPT_ID,
				js: ['badge.js'],
				matches: [ALL_SITES],
				runAt: 'document_idle',
				persistAcrossSessions: true
			}
		]);
	} else if (!want && existing.length) {
		await browser.scripting.unregisterContentScripts({ ids: [BADGE_SCRIPT_ID] });
	}
	return { registered: want };
}
