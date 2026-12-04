// Feed fetcher CLI, until the scheduler (SI-522) runs fetches by itself.
//
//   pnpm feeds check <file.opml | url>… [--json report.json]
//       Fetches and parses every feed, writes nothing to the database, prints an error report.
//   pnpm feeds fetch [--source <id>]… [--json report.json]
//       Refreshes sources in the app database (all with subscribers, or the given ones).
//
// Uses DATABASE_PATH, else apps/web/data/hotaru.db, like the app.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { parseOpml } from 'feedsmith';
import { sources, subscriptions } from '../src/db/schema.ts';
import { FeedFetchError, type FetchErrorKind } from '../src/feeds/http.ts';
import { HostPool } from '../src/feeds/pool.ts';
import { fetchFeed, refreshSources } from '../src/feeds/refresh.ts';
import { startRuntime, stopRuntime } from '../src/runtime.ts';

const usage = `Usage:
  feeds check <file.opml | url>… [--json <file>]
  feeds fetch [--source <id>]… [--json <file>]`;

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		source: { type: 'string', multiple: true },
		json: { type: 'string' },
		help: { type: 'boolean', short: 'h', default: false }
	}
});
const [command, ...targets] = positionals;

interface Row {
	url: string;
	title?: string;
	outcome: 'ok' | 'not_modified' | 'failed';
	items: number;
	newItems?: number;
	kind?: FetchErrorKind;
	httpStatus?: number;
	error?: string;
	movedTo?: string;
	ms: number;
}

interface OpmlOutline {
	text?: string;
	title?: string;
	xmlUrl?: string;
	outlines?: OpmlOutline[];
}

/** Every feed URL in an OPML file, once, with its title. */
function feedsFromOpml(path: string): Array<{ url: string; title?: string }> {
	const opml = parseOpml(readFileSync(path, 'utf8'));
	const found = new Map<string, string | undefined>();
	const walk = (outlines: OpmlOutline[] = []) => {
		for (const outline of outlines) {
			if (outline.xmlUrl && !found.has(outline.xmlUrl)) {
				found.set(outline.xmlUrl, outline.title ?? outline.text);
			}
			walk(outline.outlines);
		}
	};
	walk(opml.body?.outlines as OpmlOutline[] | undefined);
	return [...found].map(([url, title]) => ({ url, title }));
}

function progress(done: number, total: number) {
	if (process.stderr.isTTY) process.stderr.write(`\r${done}/${total}`);
}

async function check(): Promise<Row[]> {
	const feeds = targets.flatMap((target) =>
		/^https?:\/\//.test(target) ? [{ url: target, title: undefined }] : feedsFromOpml(target)
	);
	if (!feeds.length) {
		console.log(usage);
		process.exit(1);
	}
	const pool = new HostPool();
	let done = 0;
	return Promise.all(
		feeds.map(async ({ url, title }): Promise<Row> => {
			const started = performance.now();
			try {
				const result = await fetchFeed(url, { pool });
				const row: Row = {
					url,
					title: (result.status === 'ok' ? result.feed.title : undefined) ?? title,
					outcome: result.status === 'ok' ? 'ok' : 'not_modified',
					items: result.status === 'ok' ? result.feed.items.length : 0,
					movedTo: result.permanentUrl,
					ms: Math.round(performance.now() - started)
				};
				return row;
			} catch (error) {
				const e =
					error instanceof FeedFetchError
						? error
						: new FeedFetchError('network', String((error as Error)?.message ?? error));
				return {
					url,
					title,
					outcome: 'failed',
					items: 0,
					kind: e.kind,
					httpStatus: e.httpStatus,
					error: e.message,
					ms: Math.round(performance.now() - started)
				};
			} finally {
				progress(++done, feeds.length);
			}
		})
	);
}

async function fetchStored(): Promise<Row[]> {
	const { db } = startRuntime();
	try {
		const ids =
			values.source ??
			db
				.selectDistinct({ id: sources.id })
				.from(sources)
				.innerJoin(subscriptions, eq(subscriptions.sourceId, sources.id))
				.all()
				.map((r) => r.id);
		const titles = new Map(
			db
				.select({ id: sources.id, title: sources.title })
				.from(sources)
				.all()
				.map((s) => [s.id, s.title ?? undefined])
		);
		let done = 0;
		const results = await refreshSources(db, ids, {
			onResult: () => progress(++done, ids.length)
		});
		return results.map((r) => ({
			url: r.url,
			title: titles.get(r.sourceId),
			outcome: r.outcome === 'updated' ? 'ok' : r.outcome,
			items: r.feedItems,
			newItems: r.newItems,
			kind: r.error?.kind,
			httpStatus: r.error?.httpStatus,
			error: r.error?.message,
			movedTo: r.movedTo,
			ms: r.durationMs
		}));
	} finally {
		stopRuntime();
	}
}

if (values.help || (command !== 'check' && command !== 'fetch')) {
	console.log(usage);
	process.exit(values.help ? 0 : 1);
}

const started = performance.now();
const rows = command === 'check' ? await check() : await fetchStored();
if (process.stderr.isTTY) process.stderr.write('\r');

const failed = rows.filter((r) => r.outcome === 'failed');
const byKind = new Map<string, Row[]>();
for (const row of failed) {
	const key = row.kind === 'http' ? `HTTP ${row.httpStatus}` : row.kind!;
	byKind.set(key, [...(byKind.get(key) ?? []), row]);
}
const ok = rows.filter((r) => r.outcome !== 'failed');

console.log(
	`${rows.length} feeds in ${((performance.now() - started) / 1000).toFixed(1)} s: ` +
		`${ok.length} ok, ${failed.length} failed. ` +
		`${rows.reduce((n, r) => n + r.items, 0)} items` +
		(command === 'fetch' ? `, ${rows.reduce((n, r) => n + (r.newItems ?? 0), 0)} new` : '') +
		'.'
);
const moved = rows.filter((r) => r.movedTo);
if (moved.length) {
	console.log(`\nMoved permanently (${moved.length}):`);
	for (const r of moved) console.log(`  ${r.url}\n    → ${r.movedTo}`);
}
const empty = ok.filter((r) => r.outcome === 'ok' && r.items === 0);
if (empty.length) {
	console.log(`\nNo items (${empty.length}):`);
	for (const r of empty) console.log(`  ${r.title ?? ''}  ${r.url}`);
}
if (failed.length) {
	console.log('\nErrors:');
	for (const [kind, list] of [...byKind].sort((a, b) => b[1].length - a[1].length)) {
		console.log(`\n  ${kind} (${list.length})`);
		for (const r of list) console.log(`    ${r.title ?? ''}  ${r.url}\n      ${r.error}`);
	}
}
if (values.json) {
	writeFileSync(values.json, JSON.stringify(rows, null, '\t'));
	console.log(`\nReport: ${values.json}`);
}
