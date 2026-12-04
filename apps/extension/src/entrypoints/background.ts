/**
 * The background: the only place that calls the Hotaru API (lib/api.ts), the context menu, and
 * the count on the icon. It may stop at any time, so every listener is registered at once and
 * nothing is kept between events.
 */
import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { config as zodConfig } from 'zod';
import { handleApi } from '../lib/api.ts';
import { showCount, styleBadge, syncBadgeScript } from '../lib/badge.ts';
import type { Request, Result } from '../lib/messages.ts';
import { permitted } from '../lib/sender.ts';
import { loadSettings } from '../lib/settings.ts';

// The SDK checks answers with zod, which would probe for eval; extension pages forbid it.
zodConfig({ jitless: true });

const MENU_ID = 'subscribe-link';

/** The popup page in a window of its own, for an address that isn't the tab's: a right-clicked link. */
function openPopupFor(url: string) {
	return browser.windows.create({
		url: browser.runtime.getURL(`/popup.html?url=${encodeURIComponent(url)}`),
		type: 'popup',
		width: 420,
		height: 600
	});
}

async function handle(
	message: Request,
	sender: Browser.runtime.MessageSender
): Promise<Result<unknown>> {
	const request = permitted(message, sender, browser.runtime.getURL('/'));
	if (!request) return { ok: false, message: 'Not allowed.' };
	try {
		switch (request.type) {
			case 'test':
			case 'discover':
			case 'subscribe':
			case 'tags':
				return await handleApi(request, { loadSettings });
			case 'syncBadge':
				return { ok: true, value: await syncBadgeScript() };
			case 'pageLinks': {
				if (request.tabId === undefined) return { ok: false, message: 'No tab to count for.' };
				return { ok: true, value: { count: await showCount(request.tabId, request.links) } };
			}
			default:
				return { ok: false, message: 'Unknown request.' };
		}
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : String(error) };
	}
}

export default defineBackground(() => {
	browser.runtime.onInstalled.addListener(({ reason }) => {
		browser.contextMenus.create({ id: MENU_ID, title: 'Subscribe in Hotaru', contexts: ['link'] });
		void styleBadge();
		void syncBadgeScript();
		if (reason === 'install') void browser.runtime.openOptionsPage();
	});

	browser.runtime.onStartup.addListener(() => {
		void styleBadge();
		void syncBadgeScript();
	});

	// Taking access to all sites back in the browser's own settings turns the badge off.
	browser.permissions.onRemoved.addListener(() => void syncBadgeScript());

	browser.contextMenus.onClicked.addListener((info) => {
		if (info.menuItemId === MENU_ID && info.linkUrl) void openPopupFor(info.linkUrl);
	});

	browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
		// Only this extension's own pages and scripts; permitted() tells the two apart.
		if (sender.id !== browser.runtime.id) return false;
		void handle(message as Request, sender).then(sendResponse);
		// The answer comes later: keep the channel open (Chrome and Firefox both understand this).
		return true;
	});
});
