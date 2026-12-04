import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { BADGE_SCRIPT_ID, showCount, syncBadgeScript } from './badge.ts';
import { saveSettings } from './settings.ts';

/** Whether the browser has given access to all sites. The fake has no permissions… */
let allSites = false;
/** …and no registered scripts, so both are kept here. */
let scripts: string[] = [];
const registered = async () => scripts;

describe('syncBadgeScript', () => {
	beforeEach(() => {
		fakeBrowser.reset();
		allSites = false;
		scripts = [];
		vi.spyOn(fakeBrowser.permissions, 'contains').mockImplementation(async () => allSites);
		const { scripting } = fakeBrowser;
		vi.spyOn(scripting, 'getRegisteredContentScripts').mockImplementation(
			async (filter) =>
				scripts
					.filter((id) => !filter?.ids || filter.ids.includes(id))
					.map((id) => ({ id, matches: [] })) as never
		);
		vi.spyOn(scripting, 'registerContentScripts').mockImplementation(async (list) => {
			scripts.push(...list.map((script) => script.id));
		});
		vi.spyOn(scripting, 'unregisterContentScripts').mockImplementation(async (filter) => {
			scripts = scripts.filter((id) => !filter?.ids?.includes(id));
		});
	});

	it('registers the counting script only with the setting and access to all sites', async () => {
		await saveSettings({ badge: true });
		expect(await syncBadgeScript()).toEqual({ registered: false });
		expect(await registered()).toEqual([]);

		allSites = true;
		expect(await syncBadgeScript()).toEqual({ registered: true });
		expect(await registered()).toEqual([BADGE_SCRIPT_ID]);
		// Running it again changes nothing.
		await syncBadgeScript();
		expect(await registered()).toEqual([BADGE_SCRIPT_ID]);
	});

	it('removes it when the setting goes off', async () => {
		allSites = true;
		await saveSettings({ badge: true });
		await syncBadgeScript();
		await saveSettings({ badge: false });
		expect(await syncBadgeScript()).toEqual({ registered: false });
		expect(await registered()).toEqual([]);
	});

	it('removes it when access to all sites is taken back', async () => {
		allSites = true;
		await saveSettings({ badge: true });
		await syncBadgeScript();
		allSites = false;
		expect(await syncBadgeScript()).toEqual({ registered: false });
		expect(await registered()).toEqual([]);
	});
});

describe('showCount', () => {
	beforeEach(() => fakeBrowser.reset());

	it('puts the number of feed links on the tab’s icon, nothing for none', async () => {
		const rss = { rel: 'alternate', type: 'application/rss+xml', href: 'https://a.test/feed' };
		expect(await showCount(7, [rss])).toBe(1);
		expect(await fakeBrowser.action.getBadgeText({ tabId: 7 })).toBe('1');
		expect(await showCount(7, [])).toBe(0);
		expect(await fakeBrowser.action.getBadgeText({ tabId: 7 })).toBe('');
	});
});
