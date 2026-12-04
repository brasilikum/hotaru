import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { startImport } from './import-jobs.ts';
import {
	addItems,
	arrivedSince,
	markAllRead,
	starred,
	stream,
	streamQuery,
	unreadCount,
	updateItemState,
	type NewItem
} from './items.ts';
import { OpmlError } from './opml.ts';
import { updateReadingPreferences } from './preferences.ts';
import { listSubscriptions, subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';
import { channelFeedUrl, parseCsv, readTakeoutCsv } from './youtube-takeout.ts';

let db: Db;
let sqlite: ReturnType<typeof testDb>['sqlite'];
let alice: string;

beforeEach(() => {
	({ db, sqlite } = testDb());
	alice = createUser(db, 'alice');
});

const A = 'UCaaaaaaaaaaaaaaaaaaaaaa';
const B = 'UCbbbbbbbbbbbbbbbbbbbbbb';

describe('Google Takeout subscriptions', () => {
	it('reads channels by position, whatever language the header is in', () => {
		const csv =
			'\uFEFFKanal-ID,Kanal-URL,Kanaltitel\r\n' +
			`${A},http://www.youtube.com/channel/${A},"Talks, with commas"\r\n` +
			`${B},http://www.youtube.com/channel/${B},"Say ""hi"""\r\n` +
			`${A},http://www.youtube.com/channel/${A},Again\r\n` +
			'not-a-channel,http://example.com,Broken\r\n' +
			'\r\n';
		const contents = readTakeoutCsv(csv);
		expect(contents.entries).toEqual([
			{
				type: 'youtube',
				url: channelFeedUrl(A),
				title: 'Talks, with commas',
				siteUrl: `http://www.youtube.com/channel/${A}`,
				tags: []
			},
			expect.objectContaining({ url: channelFeedUrl(B), title: 'Say "hi"' })
		]);
		expect(contents.repeated).toBe(1);
		expect(contents.invalid).toEqual([
			{ title: 'Broken', url: 'http://example.com', reason: 'No channel ID' }
		]);
	});

	it('parses quoted line breaks and a last line without a newline', () => {
		expect(parseCsv('a,"b\nc",d\ne,f')).toEqual([
			['a', 'b\nc', 'd'],
			['e', 'f']
		]);
	});

	it('refuses a CSV without channels', () => {
		expect(() => readTakeoutCsv('Name,Email\nAnn,ann@example.test')).toThrow(OpmlError);
	});

	it('imports the channels as YouTube sources, alongside OPML', () => {
		const csv = `Channel Id,Channel Url,Channel Title\n${A},http://www.youtube.com/channel/${A},Alpha\n`;
		const job = startImport(db, alice, csv, { fetch: false });
		expect(job).toMatchObject({ feeds: 1, added: 1, skipped: 0 });
		expect(listSubscriptions(db, alice)).toMatchObject([
			{ customTitle: 'Alpha', type: 'youtube', url: channelFeedUrl(A) }
		]);

		// The same channel found through feed discovery is the same source.
		const again = startImport(db, alice, csv, { fetch: false });
		expect(again).toMatchObject({ added: 0, skipped: 1 });
	});
});

describe('hiding Shorts and live streams', () => {
	const video = (n: number, videoKind: NewItem['videoKind']): NewItem => ({
		guid: `yt:video:video${String(n).padStart(6, '0')}`,
		url: `https://www.youtube.com/watch?v=video${n}`,
		title: `${videoKind} ${n}`,
		publishedAt: new Date(Date.UTC(2026, 10, n)),
		videoKind
	});

	function channel() {
		const { source } = subscribe(db, alice, { type: 'youtube', url: channelFeedUrl(A) });
		addItems(db, source.id, [
			video(1, 'video'),
			video(2, 'short'),
			video(3, 'live'),
			video(4, 'video')
		]);
		const blog = subscribe(db, alice, { type: 'rss', url: 'https://example.test/feed' }).source;
		addItems(db, blog.id, [
			{ guid: 'post', title: 'post', publishedAt: new Date(Date.UTC(2026, 10, 5)) }
		]);
	}

	it('leaves hidden kinds out of the stream and its counts, but not out of Starred', () => {
		channel();
		const titles = () => stream(db, alice).map((e) => e.title);
		expect(titles()).toEqual(['post', 'video 4', 'live 3', 'short 2', 'video 1']);

		const short = stream(db, alice).find((e) => e.videoKind === 'short')!;
		updateItemState(db, alice, short.itemId, { starred: true });

		updateReadingPreferences(db, alice, { hideShorts: true });
		expect(titles()).toEqual(['post', 'video 4', 'live 3', 'video 1']);
		expect(unreadCount(db, alice)).toBe(4);
		expect(arrivedSince(db, alice, new Date(0))).toBe(4);

		updateReadingPreferences(db, alice, { hideLive: true });
		expect(titles()).toEqual(['post', 'video 4', 'video 1']);
		expect(unreadCount(db, alice)).toBe(3);

		// Starred is the user's own choice: it keeps the Short.
		expect(starred(db, alice).map((e) => e.title)).toEqual(['short 2']);
	});

	it('marks only what the user sees as read', () => {
		channel();
		updateReadingPreferences(db, alice, { hideShorts: true });
		const [newest] = stream(db, alice);
		expect(markAllRead(db, alice, newest!)).toBe(4);

		updateReadingPreferences(db, alice, { hideShorts: false });
		expect(stream(db, alice, { unreadOnly: true }).map((e) => e.title)).toEqual(['short 2']);
	});

	it('still reads the stream from its index without sorting', () => {
		updateReadingPreferences(db, alice, { hideShorts: true, hideLive: true });
		const { sql, params } = streamQuery(db, alice, { unreadOnly: true }).toSQL();
		const plan = sqlite.prepare(`explain query plan ${sql}`).all(...params) as { detail: string }[];
		const details = plan.map((row) => row.detail).join('\n');
		expect(details).toContain('user_items_stream_idx');
		expect(details).not.toContain('TEMP B-TREE');
	});
});
