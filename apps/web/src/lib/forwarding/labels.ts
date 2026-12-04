// Words for Readwise Reader and MyMind (SI-562), shared by the settings, the reader and rules.
import type { ItemFormat, ReadwiseLocation, StreamItem } from '@hotaru/sdk';

export type ForwardKind = 'readwise' | 'mymind';

export const SERVICE_LABELS: Record<ForwardKind, string> = {
	readwise: 'Readwise Reader',
	mymind: 'MyMind'
};

/** Short names, for buttons. */
export const SERVICE_SHORT: Record<ForwardKind, string> = {
	readwise: 'Readwise',
	mymind: 'MyMind'
};

export const FORMAT_LABELS: Record<ItemFormat, { label: string; hint: string; short: string }> = {
	long: { label: 'Long reads', hint: 'Articles of at least the minutes below', short: 'long read' },
	video: { label: 'Videos', hint: 'YouTube videos, Shorts and live streams', short: 'video' },
	quick: { label: 'Quick reads', hint: 'Everything else: short posts, links', short: 'quick read' }
};

export const LOCATION_LABELS: Record<ReadwiseLocation, string> = {
	new: 'Inbox',
	later: 'Later',
	archive: 'Archive',
	feed: 'Feed'
};

type Status = StreamItem['readwiseStatus'];

/** What a send button says for an item's state. */
export function sendLabel(kind: ForwardKind, status: Status, error?: string | null) {
	const name = SERVICE_SHORT[kind];
	if (status === 'saved') return `Sent to ${name}. Send again`;
	if (status === 'saving') return `On its way to ${name}…`;
	if (status === 'failed')
		return `Sending to ${name} failed${error ? `: ${error}` : ''}. Try again`;
	return `Send to ${name}`;
}
