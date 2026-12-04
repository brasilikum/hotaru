import { createHmac } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decryptSecret, secretKey } from '../crypto/secrets.ts';
import type { Db } from '../db/client.ts';
import { integrations, items } from '../db/schema.ts';
import { testServer } from '../feeds/test-server.ts';
import { mymindToken } from '../integrations/mymind-api.ts';
import { createActionRule } from './action-rules.ts';
import { itemFormat, longReadWords } from './forward-queue.ts';
import {
	connectMymind,
	connectReadwise,
	disconnectForward,
	forwardConnection,
	forwardSave,
	mymindSpaceChoices,
	recentForwards,
	retryForwards,
	sendItem,
	updateForwardSettings,
	type ForwardOptions
} from './forwarding.ts';
import { addItems, stream, updateItemState } from './items.ts';
import { connectRaindrop, saveToRaindrop } from './raindrop.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

const READWISE_TOKEN = 'readwise-token-0123456789';
const RAINDROP_TOKEN = 'raindrop-token-0123456789';
const MYMIND_KEY = { keyId: 'kid-123', secret: Buffer.alloc(32, 7).toString('base64') };

/** What the fakes answer next, and what they were sent. */
const fake = {
	/** Status codes for the next save calls (Readwise or MyMind), in order; then success. */
	failures: [] as number[],
	requests: [] as { service: string; path: string; body: Record<string, unknown> | null }[],
	/** URLs the fake services have, to answer 200 instead of 201. */
	known: new Set<string>()
};

const jsonReply = (res: ServerResponse, status: number, body: unknown, headers = {}) =>
	res
		.writeHead(status, { 'content-type': 'application/json', ...headers })
		.end(body === null ? '' : JSON.stringify(body));

async function readJson(req: IncomingMessage) {
	let raw = '';
	for await (const chunk of req) raw += chunk;
	return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

/** Checks a MyMind JWT as MyMind would: kid, method, path, expiry and the HMAC. */
function mymindAuthorized(req: IncomingMessage, path: string): boolean {
	const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
	if (!token || !req.headers['user-agent']) return false;
	const [header, payload, signature] = token.split('.');
	const expected = createHmac('sha256', Buffer.from(MYMIND_KEY.secret, 'base64'))
		.update(`${header}.${payload}`)
		.digest('base64url');
	if (signature !== expected) return false;
	const head = JSON.parse(Buffer.from(header!, 'base64url').toString());
	const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString());
	return (
		head.alg === 'HS256' &&
		head.kid === MYMIND_KEY.keyId &&
		claims.method === req.method &&
		claims.path === path &&
		claims.exp - claims.iat === 300
	);
}

function route(service: 'readwise' | 'mymind' | 'raindrop', path: string) {
	return (req: IncomingMessage, res: ServerResponse) => {
		void (async () => {
			const body = await readJson(req);
			fake.requests.push({ service, path, body });
			if (service === 'raindrop') {
				if (req.headers.authorization !== `Bearer ${RAINDROP_TOKEN}`)
					return jsonReply(res, 401, { result: false });
				if (path === '/rd/user')
					return jsonReply(res, 200, { result: true, user: { _id: 1, fullName: 'R' } });
				return jsonReply(res, 200, { result: true, item: { _id: 77 } });
			}
			const ok =
				service === 'readwise'
					? req.headers.authorization === `Token ${READWISE_TOKEN}`
					: mymindAuthorized(req, path);
			if (!ok) return jsonReply(res, 401, { detail: 'Invalid token.' });
			if (path === '/v2/auth/') return jsonReply(res, 204, null);
			if (path === '/spaces')
				return jsonReply(res, 200, [
					{ id: 'sp-2', name: 'Reading', color: '#fff', created: '2026-01-01T00:00:00Z' },
					{ id: 'sp-1', name: 'Design', color: '#000', created: '2026-01-01T00:00:00Z' }
				]);
			const failure = fake.failures.shift();
			if (failure === 429)
				return service === 'mymind'
					? jsonReply(
							res,
							429,
							{ type: 'RateLimited', status: 429, detail: 'Out of credits.' },
							{ ratelimit: '"burst";r=0;t=240, "sustained";r=500;t=86400' }
						)
					: jsonReply(res, 429, { detail: 'Slow down.' }, { 'retry-after': '90' });
			if (failure === 400) return jsonReply(res, 400, { url: ['Enter a valid URL.'] });
			if (failure) return jsonReply(res, failure, { detail: 'Oops.' });
			const url = String(body?.url);
			const status = fake.known.has(url) ? 200 : 201;
			fake.known.add(url);
			return service === 'readwise'
				? jsonReply(res, status, { id: 'doc-1', url: 'https://read.readwise.io/new/read/doc-1' })
				: jsonReply(res, status, { id: 'obj-1', url, title: body?.title });
		})();
	};
}

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
	server = await testServer({
		'/v2/auth/': route('readwise', '/v2/auth/'),
		'/v3/save/': route('readwise', '/v3/save/'),
		'/spaces': route('mymind', '/spaces'),
		'/objects': route('mymind', '/objects'),
		'/rd/user': route('raindrop', '/rd/user'),
		'/rd/raindrop': route('raindrop', '/rd/raindrop')
	});
});
afterAll(() => server.close());

let db: Db;
let userId: string;
let sourceId: string;
let clock: Date;
let options: ForwardOptions;
const key = secretKey('test-secret-0123456789abcdef0123456789');

/** The ids of the stream's items by title. */
const idOf = (title: string) => stream(db, userId).find((i) => i.title === title)!.itemId;

/** Marks an item's text extracted, with `words` words. */
function extracted(itemId: string, words: number) {
	db.update(items)
		.set({ wordCount: words, textExtractedAt: clock, textSource: 'article' })
		.where(eq(items.id, itemId))
		.run();
}

const sent = (service: string) =>
	fake.requests.filter(
		(r) => r.service === service && (r.path === '/v3/save/' || r.path === '/objects')
	);

beforeEach(() => {
	({ db } = testDb());
	userId = createUser(db, 'reader');
	const { source } = subscribe(db, userId, { type: 'rss', url: 'https://feed.test/rss' });
	sourceId = source.id;
	addItems(db, source.id, [
		{
			guid: 'long',
			url: 'https://site.test/long',
			title: 'A long read',
			author: 'Ada',
			excerpt: 'Many words.',
			imageUrl: 'https://site.test/long.jpg',
			publishedAt: new Date('2026-11-12T10:00:00Z')
		},
		{
			guid: 'short',
			url: 'https://site.test/short',
			title: 'A quick one',
			publishedAt: new Date('2026-11-12T09:00:00Z')
		},
		{ guid: 'nolink', title: 'No link', publishedAt: new Date('2026-11-12T08:00:00Z') }
	]);
	// Arrivals are stamped with the real time; the clock starts there.
	clock = new Date(Date.now() + 1000);
	options = {
		readwise: { baseUrl: server.url('') },
		mymind: { baseUrl: server.url('') },
		key,
		now: () => clock
	};
	fake.failures = [];
	fake.requests = [];
	fake.known.clear();
});

const later = (ms: number) => (clock = new Date(clock.getTime() + ms));

describe('connecting', () => {
	it('checks a Readwise token, keeps it encrypted, and starts with the n8n routing', async () => {
		const connection = await connectReadwise(db, userId, ` ${READWISE_TOKEN} `, options);
		expect(connection).toMatchObject({
			kind: 'readwise',
			sendOn: ['raindrop'],
			formats: ['long', 'video'],
			longReadMinutes: 5,
			location: 'new',
			tags: [],
			lastError: null
		});
		const row = db.select().from(integrations).get()!;
		expect(row.credentials).not.toContain(READWISE_TOKEN);
		expect(decryptSecret(row.credentials, key)).toBe(READWISE_TOKEN);
	});

	it('keeps nothing for a token or key the service rejects', async () => {
		await expect(connectReadwise(db, userId, 'wrong', options)).rejects.toMatchObject({
			kind: 'unauthorized'
		});
		await expect(
			connectMymind(
				db,
				userId,
				{ keyId: 'kid-123', secret: Buffer.alloc(32, 1).toString('base64') },
				options
			)
		).rejects.toMatchObject({ kind: 'unauthorized' });
		await expect(
			connectMymind(db, userId, { keyId: 'kid-123', secret: 'not a secret' }, options)
		).rejects.toMatchObject({ kind: 'unauthorized' });
		expect(db.select().from(integrations).all()).toEqual([]);
	});

	it('checks a MyMind access key with a signed request, and lists the spaces by name', async () => {
		const connection = await connectMymind(db, userId, MYMIND_KEY, options);
		expect(connection).toMatchObject({
			kind: 'mymind',
			account: 'kid-123',
			sendOn: ['raindrop'],
			formats: ['long', 'video', 'quick'],
			spaceId: null
		});
		const choices = await mymindSpaceChoices(db, userId, options);
		expect(choices).toEqual({
			ok: true,
			spaces: [
				{ id: 'sp-1', name: 'Design' },
				{ id: 'sp-2', name: 'Reading' }
			]
		});
	});

	it('cleans the routing and defaults it is given', async () => {
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		const updated = updateForwardSettings(db, userId, 'readwise', {
			sendOn: ['star', 'star', 'nonsense' as 'star', 'raindrop'],
			formats: ['video', 'long'],
			longReadMinutes: 999,
			tags: [' later ', 'Later', ''],
			location: 'later',
			spaceId: 'ignored for Readwise'
		});
		expect(updated).toMatchObject({
			sendOn: ['star', 'raindrop'],
			formats: ['long', 'video'],
			longReadMinutes: 120,
			tags: ['later'],
			location: 'later'
		});
		expect(updated).not.toHaveProperty('spaceId');
		expect(updateForwardSettings(db, userId, 'mymind', { tags: [] })).toBeNull();
	});
});

describe('sending by hand', () => {
	it('saves to Readwise Reader with title, author, summary, image, tags and location', async () => {
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		updateForwardSettings(db, userId, 'readwise', { tags: ['hotaru'] });
		const itemId = idOf('A long read');
		const result = await sendItem(
			db,
			userId,
			itemId,
			'readwise',
			{ tags: ['ai'], location: 'later' },
			options
		);
		expect(result).toMatchObject({
			ok: true,
			save: { status: 'saved', remoteId: 'doc-1', target: 'later' }
		});
		expect(sent('readwise')[0]!.body).toEqual({
			url: 'https://site.test/long',
			title: 'A long read',
			author: 'Ada',
			summary: 'Many words.',
			image_url: 'https://site.test/long.jpg',
			published_date: '2026-11-12T10:00:00.000Z',
			category: 'article',
			location: 'later',
			tags: ['hotaru', 'ai'],
			saved_using: 'Hotaru'
		});
		expect(stream(db, userId).find((i) => i.itemId === itemId)).toMatchObject({
			readwiseStatus: 'saved',
			mymindStatus: null
		});
	});

	it('saves to MyMind with tags and the default space', async () => {
		await connectMymind(db, userId, MYMIND_KEY, options);
		updateForwardSettings(db, userId, 'mymind', { spaceId: 'sp-2' });
		const result = await sendItem(
			db,
			userId,
			idOf('A quick one'),
			'mymind',
			{ tags: ['ai'] },
			options
		);
		expect(result).toMatchObject({ ok: true, save: { status: 'saved', remoteId: 'obj-1' } });
		expect(sent('mymind')[0]!.body).toEqual({
			url: 'https://site.test/short',
			title: 'A quick one',
			tags: [{ name: 'ai' }],
			spaces: [{ id: 'sp-2' }]
		});
		// Sending again is harmless: MyMind answers with the object it has.
		expect(await sendItem(db, userId, idOf('A quick one'), 'mymind', {}, options)).toMatchObject({
			ok: true
		});
	});

	it('refuses items without a link, outside the stream, or without a connection', async () => {
		expect(await sendItem(db, userId, idOf('A long read'), 'readwise', {}, options)).toMatchObject({
			ok: false,
			reason: 'not_connected'
		});
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		expect(await sendItem(db, userId, idOf('No link'), 'readwise', {}, options)).toMatchObject({
			reason: 'no_link'
		});
		expect(await sendItem(db, userId, 'nope', 'readwise', {}, options)).toMatchObject({
			reason: 'not_found'
		});
	});
});

describe('failed sends', () => {
	it('are retried after a passing failure, until they get through', async () => {
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		const itemId = idOf('A long read');
		fake.failures = [503];
		const result = await sendItem(db, userId, itemId, 'readwise', {}, options);
		expect(result).toMatchObject({ ok: false, reason: 'failed' });
		const failed = forwardSave(db, userId, itemId, 'readwise')!;
		expect(failed).toMatchObject({ status: 'failed', attempts: 1 });
		expect(failed.error).toContain('tries again');
		expect(failed.nextAttemptAt!.getTime()).toBe(clock.getTime() + 60_000);

		expect(await retryForwards(db, options)).toEqual({ saved: 0, failed: 0, skipped: 0 });
		later(60_000);
		expect(await retryForwards(db, options)).toEqual({ saved: 1, failed: 0, skipped: 0 });
		expect(forwardSave(db, userId, itemId, 'readwise')).toMatchObject({
			status: 'saved',
			attempts: 2,
			nextAttemptAt: null
		});
	});

	it('wait as long as MyMind’s exhausted credits ask', async () => {
		await connectMymind(db, userId, MYMIND_KEY, options);
		fake.failures = [429];
		await sendItem(db, userId, idOf('A long read'), 'mymind', {}, options);
		const save = forwardSave(db, userId, idOf('A long read'), 'mymind')!;
		expect(save.nextAttemptAt!.getTime()).toBe(clock.getTime() + 240_000);
	});

	it('are not retried when refused, and a rejected token shows on the connection', async () => {
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		fake.failures = [400];
		const refused = await sendItem(db, userId, idOf('A long read'), 'readwise', {}, options);
		expect(refused).toMatchObject({
			ok: false,
			message: 'Readwise refused it: url: Enter a valid URL.'
		});
		expect(forwardSave(db, userId, idOf('A long read'), 'readwise')!.nextAttemptAt).toBeNull();

		fake.failures = [401];
		await sendItem(db, userId, idOf('A quick one'), 'readwise', {}, options);
		expect(forwardConnection(db, userId, 'readwise')!.lastError).toContain('rejected');
		// A new token sends the failed ones again.
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		expect(forwardConnection(db, userId, 'readwise')!.lastError).toBeNull();
		expect(await retryForwards(db, options)).toMatchObject({ saved: 2 });
	});

	it('queued ones fail when the service is disconnected', async () => {
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		updateForwardSettings(db, userId, 'readwise', { sendOn: ['star'], formats: ['quick'] });
		extracted(idOf('A quick one'), 100);
		updateItemState(db, userId, idOf('A quick one'), { starred: true }, clock);
		disconnectForward(db, userId, 'readwise');
		expect(forwardSave(db, userId, idOf('A quick one'), 'readwise')).toMatchObject({
			status: 'failed',
			nextAttemptAt: null,
			error: 'Connect Readwise Reader in Settings first.'
		});
	});
});

describe('routing', () => {
	beforeEach(async () => {
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		await connectMymind(db, userId, MYMIND_KEY, options);
	});

	it('by default sends what was saved to Raindrop: long reads to Readwise, everything to MyMind', async () => {
		await connectRaindrop(db, userId, RAINDROP_TOKEN, { api: { baseUrl: server.url('/rd') }, key });
		extracted(idOf('A long read'), longReadWords(5));
		extracted(idOf('A quick one'), 120);

		// A star alone sends nothing: the routing starts with Raindrop saves only.
		updateItemState(db, userId, idOf('A long read'), { starred: true }, clock);
		expect(forwardSave(db, userId, idOf('A long read'), 'mymind')).toBeNull();

		const raindrop = { api: { baseUrl: server.url('/rd') }, key, now: () => clock };
		await saveToRaindrop(db, userId, idOf('A long read'), {}, raindrop);
		await saveToRaindrop(db, userId, idOf('A quick one'), {}, raindrop);
		expect(forwardSave(db, userId, idOf('A long read'), 'readwise')).toMatchObject({
			status: 'saving',
			trigger: 'raindrop',
			format: 'long'
		});
		// A quick read isn't one for Readwise: never queued.
		expect(forwardSave(db, userId, idOf('A quick one'), 'readwise')).toBeNull();
		expect(forwardSave(db, userId, idOf('A quick one'), 'mymind')).toMatchObject({
			format: 'quick'
		});

		expect(await retryForwards(db, options)).toEqual({ saved: 3, failed: 0, skipped: 0 });
		expect(sent('readwise').map((r) => r.body!.url)).toEqual(['https://site.test/long']);
		expect(
			sent('mymind')
				.map((r) => r.body!.url)
				.sort()
		).toEqual(['https://site.test/long', 'https://site.test/short']);

		// Saving to Raindrop again sends nothing again.
		await saveToRaindrop(db, userId, idOf('A long read'), {}, raindrop);
		expect(await retryForwards(db, options)).toEqual({ saved: 0, failed: 0, skipped: 0 });
	});

	it('waits for the text before judging a new item, then decides', async () => {
		updateForwardSettings(db, userId, 'readwise', { sendOn: ['star'] });
		updateForwardSettings(db, userId, 'mymind', { sendOn: [] });
		const itemId = idOf('A long read');
		updateItemState(db, userId, itemId, { starred: true }, clock);
		expect(forwardSave(db, userId, itemId, 'readwise')).toMatchObject({
			status: 'saving',
			format: null
		});
		expect(forwardSave(db, userId, itemId, 'mymind')).toBeNull();

		expect(await retryForwards(db, options)).toEqual({ saved: 0, failed: 0, skipped: 0 });
		expect(forwardSave(db, userId, itemId, 'readwise')!.nextAttemptAt!.getTime()).toBe(
			clock.getTime() + 5 * 60_000
		);
		extracted(itemId, 3000);
		later(5 * 60_000);
		expect(await retryForwards(db, options)).toEqual({ saved: 1, failed: 0, skipped: 0 });
		expect(forwardSave(db, userId, itemId, 'readwise')).toMatchObject({
			status: 'saved',
			format: 'long'
		});
	});

	it('drops a queued item the routing doesn’t send, judged from the feed’s text after an hour', async () => {
		updateForwardSettings(db, userId, 'readwise', { sendOn: ['star'] });
		updateForwardSettings(db, userId, 'mymind', { sendOn: [] });
		const itemId = idOf('A quick one');
		updateItemState(db, userId, itemId, { starred: true }, clock);
		later(61 * 60_000);
		expect(await retryForwards(db, options)).toEqual({ saved: 0, failed: 0, skipped: 1 });
		expect(forwardSave(db, userId, itemId, 'readwise')).toBeNull();
		expect(sent('readwise')).toEqual([]);
	});

	it('sends videos at once, as videos', async () => {
		updateForwardSettings(db, userId, 'readwise', { sendOn: ['star'] });
		db.update(items)
			.set({ videoKind: 'video' })
			.where(eq(items.id, idOf('A quick one')))
			.run();
		updateItemState(db, userId, idOf('A quick one'), { starred: true }, clock);
		expect(forwardSave(db, userId, idOf('A quick one'), 'readwise')).toMatchObject({
			format: 'video'
		});
		await retryForwards(db, options);
		expect(sent('readwise')[0]!.body).toMatchObject({ category: 'video' });
	});
});

describe('a rule’s sends', () => {
	it('are queued when the item arrives, with the rule’s location and tags, whatever the routing', async () => {
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		updateForwardSettings(db, userId, 'readwise', { sendOn: ['star'], formats: ['long'] });
		createActionRule(db, userId, {
			conditions: [{ type: 'text', field: 'title', value: 'glow' }],
			actions: [{ type: 'star' }, { type: 'readwise', location: 'later', tags: ['glow'] }]
		});
		addItems(db, sourceId, [
			{ guid: 'g', url: 'https://site.test/g', title: 'Glow worms', publishedAt: new Date() }
		]);
		const itemId = idOf('Glow worms');
		expect(forwardSave(db, userId, itemId, 'readwise')).toMatchObject({
			status: 'saving',
			trigger: 'rule',
			target: 'later',
			tags: ['glow']
		});
		later(1000);
		expect(await retryForwards(db, options)).toEqual({ saved: 1, failed: 0, skipped: 0 });
		expect(sent('readwise')[0]!.body).toMatchObject({ location: 'later', tags: ['glow'] });
	});

	it('need a connection', async () => {
		expect(() =>
			createActionRule(db, userId, {
				conditions: [{ type: 'text', field: 'title', value: 'glow' }],
				actions: [{ type: 'mymind' }]
			})
		).toThrow('Connect MyMind in Settings first.');
	});
});

describe('itemFormat', () => {
	it('is a video for YouTube, a long read from the minutes on the card, else quick', () => {
		const article = { sourceType: 'rss', videoKind: null };
		expect(itemFormat({ sourceType: 'youtube', videoKind: null, wordCount: 10 }, 5)).toBe('video');
		expect(itemFormat({ ...article, wordCount: null }, 5)).toBe('quick');
		// 1035 words show as "5 min read": a long read at 5 minutes.
		expect(itemFormat({ ...article, wordCount: 1035 }, 5)).toBe('long');
		expect(itemFormat({ ...article, wordCount: 1034 }, 5)).toBe('quick');
	});
});

describe('the MyMind token', () => {
	it('is bound to the method and path and expires after five minutes', () => {
		const token = mymindToken(MYMIND_KEY, 'post', '/objects', new Date('2026-11-13T12:00:00Z'));
		const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
		expect(claims).toEqual({ method: 'POST', path: '/objects', iat: 1794571200, exp: 1794571500 });
	});
});

describe('recentForwards', () => {
	it('lists the latest sends with their items, newest first', async () => {
		await connectReadwise(db, userId, READWISE_TOKEN, options);
		await sendItem(db, userId, idOf('A long read'), 'readwise', {}, options);
		later(1000);
		fake.failures = [400];
		await sendItem(db, userId, idOf('A quick one'), 'readwise', {}, options);
		expect(recentForwards(db, userId, 'readwise').map((s) => [s.title, s.status])).toEqual([
			['A quick one', 'failed'],
			['A long read', 'saved']
		]);
	});
});
