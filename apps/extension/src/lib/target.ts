/**
 * Which address the popup looks at: the one in `?url=` (the context menu opens the popup page in
 * a window for a right-clicked link), else the active tab's.
 */

/** The `?url=` of the popup page, when it is an http(s) address. */
export function urlParam(search: string): string | null {
	const url = new URLSearchParams(search).get('url');
	return url && isWebUrl(url) ? url : null;
}

/** Only http(s) pages can have feeds the server can fetch; not about:, chrome://, file://. */
export function isWebUrl(url: string | undefined): url is string {
	return !!url && /^https?:\/\//i.test(url);
}

/** Whether a found feed is the page itself: a feed file open in the tab. */
export function samePage(feedUrl: string, pageUrl: string): boolean {
	const strip = (u: string) => u.replace(/#.*$/, '').replace(/\/+$/, '');
	return strip(feedUrl) === strip(pageUrl);
}
