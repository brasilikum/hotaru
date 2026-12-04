// OPML import and export of a user's subscriptions (SI-525).
import { and, eq } from 'drizzle-orm';
import { generateOpml, parseOpml } from 'feedsmith';
import type { Db } from '../db/client.ts';
import { subscriptions, subscriptionTags, type SourceType } from '../db/schema.ts';
import { absoluteUrl } from '../feeds/normalize.ts';
import { QuotaError } from './quotas.ts';
import { findSource, listSubscriptions, sourceTypeOf, subscribe, tagId } from './sources.ts';

/** One feed of an OPML file. A feed listed in several folders is one entry with several tags. */
export interface OpmlEntry {
	type: SourceType;
	url: string;
	title?: string;
	siteUrl?: string;
	/** Folder names. */
	tags: string[];
}

/** An outline that can't be imported, and why. */
export interface OpmlInvalidEntry {
	title?: string;
	url?: string;
	reason: string;
}

export interface OpmlContents {
	entries: OpmlEntry[];
	invalid: OpmlInvalidEntry[];
	/** Outlines that repeat a feed already listed (Inoreader lists a feed once per folder). */
	repeated: number;
}

export class OpmlError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'OpmlError';
	}
}

interface Outline {
	text?: string;
	title?: string;
	type?: string;
	xmlUrl?: string;
	htmlUrl?: string;
	outlines?: Outline[];
}

const clean = (value: string | undefined) => value?.replace(/\s+/g, ' ').trim() || undefined;

/**
 * Reads the feeds of an OPML file. Folders become tags (only the innermost one when folders
 * are nested). A feed listed several times is one entry with the tags of every listing.
 * Throws OpmlError when the file isn't OPML.
 */
export function readOpml(xml: string): OpmlContents {
	let outlines: Outline[];
	try {
		outlines = (parseOpml(xml).body?.outlines ?? []) as Outline[];
	} catch (error) {
		// feedsmith rejects an OPML file without outlines; that's an empty list, not an error.
		if (/<opml[\s>]/i.test(xml) && !/<outline[\s>/]/i.test(xml)) {
			return { entries: [], invalid: [], repeated: 0 };
		}
		throw new OpmlError('This file is not an OPML file.', { cause: error });
	}

	const byUrl = new Map<string, OpmlEntry>();
	const invalid: OpmlInvalidEntry[] = [];
	let repeated = 0;

	const walk = (list: Outline[], folder: string | undefined) => {
		for (const outline of list) {
			const title = clean(outline.title) ?? clean(outline.text);
			const rawUrl = outline.xmlUrl?.trim();
			if (!rawUrl) {
				if (outline.outlines?.length) walk(outline.outlines, title ?? folder);
				else if (outline.type && /rss|atom|feed/i.test(outline.type)) {
					invalid.push({ title, reason: 'No feed URL' });
				}
				continue;
			}
			const url = absoluteUrl(rawUrl);
			if (!url) {
				invalid.push({ title, url: rawUrl, reason: 'Not an http(s) URL' });
				continue;
			}
			const existing = byUrl.get(url);
			if (existing) {
				repeated++;
				if (folder && !existing.tags.includes(folder)) existing.tags.push(folder);
				continue;
			}
			byUrl.set(url, {
				type: sourceTypeOf(url),
				url,
				title,
				siteUrl: absoluteUrl(outline.htmlUrl),
				tags: folder ? [folder] : []
			});
		}
	};
	walk(outlines, undefined);
	return { entries: [...byUrl.values()], invalid, repeated };
}

export interface ImportOptions {
	/** Folder names become tags. Default true. */
	keepTags?: boolean;
	/** Called after each entry, for progress. */
	onProgress?: (done: number, total: number) => void;
}

export interface ImportResult {
	/** New subscriptions. `sourceId` lets the caller fetch the new sources. */
	added: Array<{ sourceId: string; title?: string; url: string }>;
	/** Feeds the user already follows. Their missing tags are still added. */
	skipped: Array<{ title?: string; url: string }>;
	/** Feeds not followed because the account reached a quota (SI-563), with the reason. */
	refused: Array<{ title?: string; url: string; reason: string }>;
}

/**
 * Subscribes the user to every entry they don't follow yet. A feed another user already follows
 * shares its source. The OPML title becomes the subscription's title, so names given in the old
 * reader stay. Nothing from the file is written to the source itself: sources are shared, so
 * their title and site come from the feed (the fetcher), never from one user's upload.
 */
export function importSubscriptions(
	db: Db,
	userId: string,
	entries: OpmlEntry[],
	options: ImportOptions = {}
): ImportResult {
	const keepTags = options.keepTags ?? true;
	const result: ImportResult = { added: [], skipped: [], refused: [] };

	entries.forEach((entry, index) => {
		const source = findSource(db, entry.type, entry.url);
		const existing =
			source &&
			db
				.select({ id: subscriptions.id })
				.from(subscriptions)
				.where(and(eq(subscriptions.userId, userId), eq(subscriptions.sourceId, source.id)))
				.get();

		if (existing) {
			if (keepTags) addTags(db, userId, existing.id, entry.tags);
			result.skipped.push({ title: entry.title, url: entry.url });
		} else {
			try {
				const { source } = subscribe(db, userId, {
					type: entry.type,
					url: entry.url,
					title: entry.title,
					tags: keepTags ? entry.tags : []
				});
				result.added.push({ sourceId: source.id, title: entry.title, url: entry.url });
			} catch (error) {
				if (!(error instanceof QuotaError)) throw error;
				result.refused.push({ title: entry.title, url: entry.url, reason: error.message });
			}
		}
		options.onProgress?.(index + 1, entries.length);
	});
	return result;
}

function addTags(db: Db, userId: string, subscriptionId: string, names: string[]) {
	for (const name of new Set(names)) {
		db.insert(subscriptionTags)
			.values({ subscriptionId, tagId: tagId(db, userId, name) })
			.onConflictDoNothing()
			.run();
	}
}

/**
 * The user's subscriptions as OPML 2.0. Each tag is a folder; a subscription with several
 * tags appears in each of them (as Inoreader does), one without tags at the top level.
 * Importing the file again gives the same subscriptions, titles and tags. JSON APIs, web pages
 * and added links aren't feeds and stay out; a GitHub repository is its page, which Hotaru imports as its
 * releases again (SI-557).
 */
export function exportOpml(db: Db, userId: string, now = new Date()): string {
	const list = listSubscriptions(db, userId).filter(
		(s) => s.type !== 'api' && s.type !== 'web' && s.type !== 'link'
	);
	const outline = (s: (typeof list)[number]) => ({
		text: s.title,
		title: s.title,
		type: 'rss',
		xmlUrl: s.url,
		...(s.siteUrl ? { htmlUrl: s.siteUrl } : {})
	});

	const folders = new Map<string, ReturnType<typeof outline>[]>();
	const loose: ReturnType<typeof outline>[] = [];
	for (const subscription of list) {
		if (!subscription.tags.length) loose.push(outline(subscription));
		for (const tag of subscription.tags) {
			folders.set(tag, [...(folders.get(tag) ?? []), outline(subscription)]);
		}
	}
	const folderOutlines = [...folders]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([name, outlines]) => ({ text: name, title: name, outlines }));

	const outlines = [...folderOutlines, ...loose];
	// feedsmith won't generate an OPML file without outlines.
	if (!outlines.length) {
		return `<?xml version="1.0" encoding="utf-8"?>\n<opml version="2.0">\n  <head>\n    <title>Hotaru subscriptions</title>\n    <dateCreated>${now.toUTCString()}</dateCreated>\n  </head>\n  <body/>\n</opml>\n`;
	}
	return generateOpml({
		head: { title: 'Hotaru subscriptions', dateCreated: now },
		body: { outlines }
	});
}
