import { expect, type Page } from '@playwright/test';

/**
 * Waits until the app's pages are hydrated. A click on a server-rendered button before then does
 * nothing, which happens when a busy e2e run (several workers) slows the browser down.
 */
export async function hydrated(page: Page) {
	await expect(page.locator('html[data-hydrated]')).toHaveCount(1);
}
