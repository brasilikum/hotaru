import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { items, sources, subscriptions, userItems } from '../db/schema.ts';

/** Entries in the starred feed: the most recently starred items. */
export const STARRED_FEED_SIZE = 50;

/** The user's most recently starred items with their content, for the starred feed (SI-529). */
export function starredFeedEntries(db: Db, userId: string, limit = STARRED_FEED_SIZE) {
	return db
		.select({
			itemId: items.id,
			title: items.title,
			url: items.url,
			author: items.author,
			excerpt: items.excerpt,
			content: items.content,
			starredAt: userItems.starredAt,
			sourceTitle: sql<string>`coalesce(${subscriptions.title}, ${sources.title}, ${sources.url})`,
			sourceSiteUrl: sources.siteUrl
		})
		.from(userItems)
		.innerJoin(items, eq(items.id, userItems.itemId))
		.innerJoin(sources, eq(sources.id, items.sourceId))
		.leftJoin(
			subscriptions,
			and(eq(subscriptions.sourceId, items.sourceId), eq(subscriptions.userId, userItems.userId))
		)
		.where(and(eq(userItems.userId, userId), isNotNull(userItems.starredAt)))
		.orderBy(desc(userItems.starredAt), desc(userItems.itemId))
		.limit(limit)
		.all();
}

export type StarredFeedEntry = ReturnType<typeof starredFeedEntries>[number];

export interface StarredFeedOptions {
	/** Stable for the user, also across token rotations. */
	id: string;
	/** This feed's own URL (with the token). */
	selfUrl: string;
	/** The Starred view in the app. */
	viewUrl: string;
	/** The reader view of an item in the app, for items without a URL of their own. */
	itemUrl: (itemId: string) => string;
}

/**
 * The starred items as an Atom feed. Each entry is dated when it was starred, not when it was
 * published: tools such as n8n pick up new entries by date, and an old article starred today
 * must count as new. For the same reason there is no <published>, which rss-parser (n8n) would
 * prefer over <updated>.
 */
export function starredAtom(entries: StarredFeedEntry[], options: StarredFeedOptions): string {
	const newest = entries[0]?.starredAt ?? new Date(0);
	const lines = [
		'<?xml version="1.0" encoding="utf-8"?>',
		'<feed xmlns="http://www.w3.org/2005/Atom">',
		`<id>${xml(options.id)}</id>`,
		'<title>Starred · Hotaru</title>',
		`<link rel="self" type="application/atom+xml" href="${xml(options.selfUrl)}"/>`,
		`<link rel="alternate" type="text/html" href="${xml(options.viewUrl)}"/>`,
		`<updated>${newest.toISOString()}</updated>`,
		'<generator>Hotaru</generator>'
	];
	for (const entry of entries) {
		lines.push(
			'<entry>',
			`<id>urn:uuid:${xml(entry.itemId)}</id>`,
			`<title type="text">${xml(entry.title)}</title>`,
			`<link rel="alternate" href="${xml(entry.url ?? options.itemUrl(entry.itemId))}"/>`,
			`<updated>${(entry.starredAt ?? newest).toISOString()}</updated>`
		);
		if (entry.author) lines.push(`<author><name>${xml(entry.author)}</name></author>`);
		if (entry.excerpt) lines.push(`<summary type="text">${xml(entry.excerpt)}</summary>`);
		// Content was sanitized when it was fetched; here it only needs escaping.
		if (entry.content) lines.push(`<content type="html">${xml(entry.content)}</content>`);
		lines.push(
			'<source>',
			`<title>${xml(entry.sourceTitle)}</title>`,
			entry.sourceSiteUrl ? `<link rel="alternate" href="${xml(entry.sourceSiteUrl)}"/>` : '',
			'</source>',
			'</entry>'
		);
	}
	lines.push('</feed>');
	return lines.filter(Boolean).join('\n') + '\n';
}

/** Characters XML 1.0 doesn't allow at all, which feeds sometimes carry. */
// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

const ENTITIES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&apos;'
};

/** Text and attribute values for XML. */
function xml(value: string): string {
	return value.replace(INVALID_XML, '').replace(/[&<>"']/g, (c) => ENTITIES[c]!);
}
