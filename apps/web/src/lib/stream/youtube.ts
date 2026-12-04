// YouTube videos in the reader: which video an item is, and the player's address.
import type { StreamItem } from '@hotaru/sdk';

const VIDEO_ID = /^[\w-]{11}$/;

export interface YoutubeVideo {
	id: string;
	kind: NonNullable<StreamItem['videoKind']>;
}

/**
 * The video behind a YouTube item, from its link (youtube.com/watch?v=<id>, /shorts/<id>,
 * /live/<id> or youtu.be/<id>). Null for every other item. The same rule as `videoIdOf` in
 * packages/core/src/feeds/youtube.ts, which also reads the feed's guid.
 */
export function youtubeVideo(item: Pick<StreamItem, 'url' | 'videoKind'>): YoutubeVideo | null {
	if (!item.videoKind || !item.url) return null;
	let url: URL;
	try {
		url = new URL(item.url);
	} catch {
		return null;
	}
	const id =
		url.hostname === 'youtu.be'
			? url.pathname.slice(1)
			: /(^|\.)youtube\.com$/.test(url.hostname)
				? (url.searchParams.get('v') ?? /^\/(?:shorts|live)\/([\w-]+)/.exec(url.pathname)?.[1])
				: undefined;
	return id && VIDEO_ID.test(id) ? { id, kind: item.videoKind } : null;
}

/**
 * The privacy-enhanced player: youtube-nocookie.com sets no cookies until the video plays. It
 * starts at once, because the reader loads it only on a click.
 */
export function embedUrl(id: string): string {
	return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1`;
}
