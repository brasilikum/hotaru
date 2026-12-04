/**
 * Who may ask the background for what. The extension's own pages (popup, options, the popup's
 * window) may ask anything. The badge script runs inside web pages, so a page that took over its
 * renderer could speak for it: it may only report its own tab's links, never call the API.
 */
import type { Request } from './messages.ts';

export interface Sender {
	/** The page or frame the message came from. */
	url?: string;
	tab?: { id?: number };
}

/**
 * Whether the message comes from an extension page. Those opened in a tab (the settings, the
 * popup's window) have a `tab` too, so their address tells them apart from a content script.
 */
export function isExtensionPage(sender: Sender, extensionBase: string): boolean {
	return !!sender.url?.startsWith(extensionBase);
}

/**
 * The request as the background may act on it, or null when the sender may not make it. A
 * content script's count always goes to its own tab, whatever tab it names.
 */
export function permitted(request: Request, sender: Sender, extensionBase: string): Request | null {
	if (isExtensionPage(sender, extensionBase)) return request;
	const tabId = sender.tab?.id;
	if (request.type !== 'pageLinks' || tabId === undefined) return null;
	return { type: 'pageLinks', links: request.links, tabId };
}
