// The third choice for an item's image (SI-527): the Open Graph or Twitter card image of the
// article's page, for new items whose feed has neither media nor an image in the content.
import { Parser } from 'htmlparser2';
import type { Dispatcher } from 'undici';
import type { NewItem } from '../services/items.ts';
import { fetchDocument } from './http.ts';
import { absoluteUrl } from './normalize.ts';
import type { HostPool } from './pool.ts';

/** Pages looked at per fetch of a source, so a first import doesn't fetch thousands of pages. */
export const PAGE_IMAGE_LOOKUPS_PER_FETCH = 8;
/** Only items this new get a page lookup; older ones are history. */
export const PAGE_IMAGE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** The image tags are in the head; no need for the whole page. */
const HEAD_BYTES = 256 * 1024;

export interface PageImageOptions {
	pool?: HostPool;
	dispatcher?: Dispatcher;
	now?: () => Date;
}

const PREFERENCE = [
	'og:image:secure_url',
	'og:image',
	'og:image:url',
	'twitter:image',
	'twitter:image:src'
];

/** The share image a page declares: Open Graph, then Twitter card, then `link rel=image_src`. */
export function pageImage(html: string, pageUrl: string): string | undefined {
	const found = new Map<string, string>();
	let linkImage: string | undefined;
	const parser = new Parser(
		{
			onopentag(name, attribs) {
				if (name === 'body') return parser.pause();
				if (name === 'meta') {
					const key = (attribs.property ?? attribs.name ?? '').toLowerCase();
					if (PREFERENCE.includes(key) && attribs.content && !found.has(key)) {
						found.set(key, attribs.content.trim());
					}
				}
				if (name === 'link' && attribs.rel?.toLowerCase() === 'image_src' && attribs.href) {
					linkImage ??= attribs.href;
				}
			}
		},
		{ decodeEntities: true }
	);
	parser.write(html);
	parser.end();
	const image = PREFERENCE.map((key) => found.get(key)).find(Boolean) ?? linkImage;
	return absoluteUrl(image, pageUrl);
}

/**
 * Gives new items without an image the share image of their page: the newest few per fetch,
 * published in the last 14 days. A page that fails or declares no image leaves the item as it is.
 */
export async function addPageImages(
	items: NewItem[],
	options: PageImageOptions = {}
): Promise<NewItem[]> {
	const now = (options.now?.() ?? new Date()).getTime();
	const lookups = items
		.filter(
			(item) =>
				!item.imageUrl && item.url && now - item.publishedAt.getTime() < PAGE_IMAGE_MAX_AGE_MS
		)
		.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
		.slice(0, PAGE_IMAGE_LOOKUPS_PER_FETCH);
	if (!lookups.length) return items;

	const images = new Map<NewItem, string>();
	await Promise.all(
		lookups.map(async (item) => {
			const url = item.url!;
			try {
				const request = () =>
					fetchDocument(url, {
						dispatcher: options.dispatcher,
						maxBytes: HEAD_BYTES,
						truncate: true,
						headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' }
					});
				const page = await (options.pool ? options.pool.run(url, request) : request());
				if (page.status !== 'ok' || !/html/i.test(page.contentType)) return;
				const image = pageImage(page.body, page.finalUrl);
				if (image) images.set(item, image);
			} catch {
				// No image from this page; the card goes without.
			}
		})
	);
	return items.map((item) => (images.has(item) ? { ...item, imageUrl: images.get(item)! } : item));
}
