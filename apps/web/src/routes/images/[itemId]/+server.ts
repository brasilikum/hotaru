import { readFile } from 'node:fs/promises';
import {
	cachedImage,
	cachedScreenshot,
	forgetScreenshot,
	itemImage,
	runtime,
	sharedPool
} from '@hotaru/core';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * An item's image from the local cache (SI-527): downloaded, resized and stored as WebP the
 * first time it's asked for. An item without an image of its own gets the screenshot of its page,
 * once the screenshot queue took one (SI-543). Only for items in the user's stream. A 404 when the
 * item has no image or it can't be had; the card then shows its layout without an image.
 */
export const GET: RequestHandler = async ({ params, locals }) => {
	const { db, imageCache } = runtime();
	const image = itemImage(db, locals.user!.id, params.itemId);
	if (!image) error(404, 'No image.');
	let file: string | null;
	if (image.kind === 'image') {
		file = await cachedImage(image.url, imageCache, { pool: sharedPool() });
	} else {
		file = await cachedScreenshot(image.pageUrl, imageCache);
		// The cleanup deleted it: the queue takes a new one while the item is recent.
		if (!file) forgetScreenshot(db, params.itemId);
	}
	if (!file) error(404, 'No image.');
	return new Response(await readFile(file), {
		headers: {
			'content-type': 'image/webp',
			// An item's image doesn't change. Private: it comes from behind the login.
			'cache-control': 'private, max-age=2592000, immutable'
		}
	});
};
