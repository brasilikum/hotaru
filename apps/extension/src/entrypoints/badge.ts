/**
 * Counts the feeds a page announces, for the toolbar icon. Registered on every page only when
 * you turn the badge on in the settings (lib/badge.ts); otherwise never runs.
 */
import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { readPageLinks } from '../lib/feed-links.ts';

export default defineUnlistedScript(() => {
	browser.runtime.sendMessage({ type: 'pageLinks', links: readPageLinks() }).catch(() => {
		// The extension was reloaded or updated under the page; the next page load counts again.
	});
});
