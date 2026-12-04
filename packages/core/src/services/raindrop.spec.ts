import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, SecretError, secretKey } from '../crypto/secrets.ts';
import type { Db } from '../db/client.ts';
import { integrations, itemSaves } from '../db/schema.ts';
import { testServer } from '../feeds/test-server.ts';
import { createActionRule } from './action-rules.ts';
import { addItems, stream } from './items.ts';
import {
	cleanTags,
	connectRaindrop,
	disconnectRaindrop,
	MAX_SAVE_ATTEMPTS,
	raindropChoices,
	raindropConnection,
	raindropSave,
	retryRaindropSaves,
	raindropType,
	saveToRaindrop,
	updateRaindropSettings,
	type RaindropOptions
} from './raindrop.ts';
import { subscribe } from './sources.ts';
import { createUser, testDb } from './test-db.ts';

const GOOD_TOKEN = 'good-token-0123456789';

/** What the fake Raindrop answers next, and what it was sent. */
const fake = {
	/** Status codes for the next create/update calls, in order; then 200. */
	failures: [] as number[],
	/** Raindrop ids the fake no longer has (deleted by the user). */
	deleted: new Set<string>(),
	requests: [] as { method: string; path: string; body: Record<string, unknown> | null }[],
	nextId: 1000
};

const jsonReply = (res: ServerResponse, status: number, body: unknown, headers = {}) =>
	res
		.writeHead(status, { 'content-type': 'application/json', ...headers })
		.end(JSON.stringify(body));

function authorized(req: IncomingMessage, res: ServerResponse) {
	if (req.headers.authorization === `Bearer ${GOOD_TOKEN}`) return true;
	jsonReply(res, 401, { result: false, error: 'unauthorized' });
	return false;
}

async function readJson(req: IncomingMessage) {
	let raw = '';
	for await (const chunk of req) raw += chunk;
	return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

function bookmarkRoute(req: IncomingMessage, res: ServerResponse) {
	void (async () => {
		const body = await readJson(req);
		const path = new URL(req.url!, 'http://x').pathname;
		fake.requests.push({ method: req.method!, path, body });
		if (!authorized(req, res)) return;
		const failure = fake.failures.shift();
		if (failure === 429) return jsonReply(res, 429, { result: false }, { 'retry-after': '120' });
		if (failure === 400) return jsonReply(res, 400, { result: false, errorMessage: 'bad link' });
		if (failure) return jsonReply(res, failure, { result: false });
		const id = path.split('/')[2];
		if (req.method === 'PUT' && id && fake.deleted.has(id)) return jsonReply(res, 404, {});
		jsonReply(res, 200, { result: true, item: { _id: id ? Number(id) : fake.nextId++ } });
	})();
}

let server: Awaited<ReturnType<typeof testServer>>;
beforeAll(async () => {
	const route: Record<string, (req: IncomingMessage, res: ServerResponse) => void> = {
		'/user': (req, res) =>
			authorized(req, res) &&
			jsonReply(res, 200, { result: true, user: { _id: 7, fullName: 'Ada Lovelace' } }),
		'/collections': (req, res) =>
			authorized(req, res) &&
			jsonReply(res, 200, {
				result: true,
				items: [{ _id: 11, title: 'Reading', count: 4 }]
			}),
		'/collections/childrens': (req, res) =>
			authorized(req, res) &&
			jsonReply(res, 200, {
				result: true,
				items: [{ _id: 12, title: 'AI', count: 2, parent: { $id: 11 } }]
			}),
		'/tags': (req, res) =>
			authorized(req, res) &&
			jsonReply(res, 200, {
				result: true,
				items: [
					{ _id: 'svelte', count: 3 },
					{ _id: 'ai', count: 9 }
				]
			}),
		'/raindrop': bookmarkRoute
	};
	for (const id of ['1000', '1001', '1002', '1003', '1004', '1005', '555']) {
		route[`/raindrop/${id}`] = bookmarkRoute;
	}
	server = await testServer(route);
});
afterAll(() => server.close());

let db: Db;
let userId: string;
let sourceId: string;
let itemIds: string[];
let clock: Date;
let options: RaindropOptions;

beforeEach(() => {
	({ db } = testDb());
	userId = createUser(db, 'reader');
	const { source } = subscribe(db, userId, { type: 'rss', url: 'https://feed.test/rss' });
	sourceId = source.id;
	addItems(db, source.id, [
		{
			guid: 'a',
			url: 'https://site.test/a',
			title: 'Fireflies',
			excerpt: 'Cold light.',
			imageUrl: 'https://site.test/a.jpg',
			publishedAt: new Date('2026-11-12T10:00:00Z')
		},
		{
			guid: 'b',
			url: 'https://site.test/b',
			title: 'No image',
			publishedAt: new Date('2026-11-12T09:00:00Z')
		},
		{ guid: 'c', title: 'No link', publishedAt: new Date('2026-11-12T08:00:00Z') }
	]);
	itemIds = stream(db, userId).map((i) => i.itemId);
	clock = new Date('2026-11-13T12:00:00Z');
	options = {
		api: { baseUrl: server.url('') },
		key: secretKey('test-secret-0123456789abcdef0123456789'),
		now: () => clock
	};
	fake.failures = [];
	fake.deleted.clear();
	fake.requests = [];
	fake.nextId = 1000;
});

describe('stored secrets', () => {
	const key = secretKey('one-secret-0123456789abcdef0123456789');

	it('read back with the same key, never as plain text', () => {
		const stored = encryptSecret('my token', key);
		expect(stored).not.toContain('my token');
		expect(stored).toMatch(/^v1\./);
		expect(decryptSecret(stored, key)).toBe('my token');
		// A fresh IV every time.
		expect(encryptSecret('my token', key)).not.toBe(stored);
	});

	it('fail with another server secret or a changed value', () => {
		const stored = encryptSecret('my token', key);
		const other = secretKey('another-secret-0123456789abcdef01234567');
		expect(() => decryptSecret(stored, other)).toThrow(SecretError);
		const tampered = stored.slice(0, -2) + (stored.endsWith('A') ? 'BB' : 'AA');
		expect(() => decryptSecret(tampered, key)).toThrow(SecretError);
		expect(() => decryptSecret('garbage', key)).toThrow(SecretError);
	});
});

describe('connecting Raindrop', () => {
	it('checks the token with Raindrop and keeps it encrypted', async () => {
		const connection = await connectRaindrop(db, userId, `  ${GOOD_TOKEN} `, options);
		expect(connection).toMatchObject({
			account: 'Ada Lovelace',
			defaultCollectionId: -1,
			askOnSave: true,
			lastError: null
		});
		const row = db.select().from(integrations).get()!;
		expect(row.credentials).not.toContain(GOOD_TOKEN);
		expect(decryptSecret(row.credentials, options.key)).toBe(GOOD_TOKEN);
	});

	it('keeps nothing for a token Raindrop rejects', async () => {
		await expect(connectRaindrop(db, userId, 'wrong', options)).rejects.toMatchObject({
			kind: 'unauthorized'
		});
		expect(raindropConnection(db, userId)).toBeNull();
	});

	it('changes the settings, and forgets the token on disconnect', async () => {
		await connectRaindrop(db, userId, GOOD_TOKEN, options);
		expect(
			updateRaindropSettings(db, userId, { defaultCollectionId: 12, askOnSave: false })
		).toMatchObject({ defaultCollectionId: 12, askOnSave: false });
		expect(disconnectRaindrop(db, userId)).toBe(true);
		expect(raindropConnection(db, userId)).toBeNull();
		expect(updateRaindropSettings(db, userId, { askOnSave: true })).toBeNull();
	});

	it('is per user', async () => {
		await connectRaindrop(db, userId, GOOD_TOKEN, options);
		const other = createUser(db, 'other');
		expect(raindropConnection(db, other)).toBeNull();
	});
});

describe('collections and tags', () => {
	it('lists Unsorted, root and nested collections, and tags by use', async () => {
		await connectRaindrop(db, userId, GOOD_TOKEN, options);
		const choices = await raindropChoices(db, userId, options);
		expect(choices).toEqual({
			ok: true,
			collections: [
				{ id: -1, title: 'Unsorted', parentId: null, count: 0 },
				{ id: 11, title: 'Reading', parentId: null, count: 4 },
				{ id: 12, title: 'AI', parentId: 11, count: 2 }
			],
			tags: [
				{ name: 'ai', count: 9 },
				{ name: 'svelte', count: 3 }
			]
		});
	});

	it('needs a connection', async () => {
		expect(await raindropChoices(db, userId, options)).toMatchObject({
			ok: false,
			reason: 'not_connected'
		});
	});
});

describe('saving an item', () => {
	beforeEach(() => connectRaindrop(db, userId, GOOD_TOKEN, options));

	it('creates the bookmark with title, link, excerpt, image, tags and collection', async () => {
		const result = await saveToRaindrop(
			db,
			userId,
			itemIds[0]!,
			{ collectionId: 12, tags: [' ai ', 'AI', 'light', ''] },
			options
		);
		expect(result).toMatchObject({ ok: true, save: { status: 'saved', remoteId: '1000' } });
		const sent = fake.requests.at(-1)!;
		expect(sent.method).toBe('POST');
		expect(sent.body).toEqual({
			link: 'https://site.test/a',
			title: 'Fireflies',
			type: 'link',
			excerpt: 'Cold light.',
			cover: 'https://site.test/a.jpg',
			tags: ['ai', 'light'],
			collection: { $id: 12 }
		});
		expect(stream(db, userId).find((i) => i.itemId === itemIds[0])?.raindropStatus).toBe('saved');
		expect(stream(db, userId).find((i) => i.itemId === itemIds[1])?.raindropStatus).toBeNull();
	});

	it('goes to the default collection, and lets Raindrop find the image when there is none', async () => {
		updateRaindropSettings(db, userId, { defaultCollectionId: 11 });
		await saveToRaindrop(db, userId, itemIds[1]!, {}, options);
		expect(fake.requests.at(-1)!.body).toEqual({
			link: 'https://site.test/b',
			title: 'No image',
			type: 'link',
			tags: [],
			collection: { $id: 11 },
			pleaseParse: {}
		});
	});

	it('updates the same bookmark when saved again, and saves anew when it was deleted', async () => {
		await saveToRaindrop(db, userId, itemIds[0]!, { tags: ['one'] }, options);
		const again = await saveToRaindrop(db, userId, itemIds[0]!, { collectionId: 11 }, options);
		expect(fake.requests.at(-1)).toMatchObject({ method: 'PUT', path: '/raindrop/1000' });
		expect(again).toMatchObject({ ok: true, save: { remoteId: '1000', collectionId: 11 } });

		fake.deleted.add('1000');
		const anew = await saveToRaindrop(db, userId, itemIds[0]!, {}, options);
		expect(anew).toMatchObject({ ok: true, save: { remoteId: '1001' } });
		expect(fake.requests.slice(-2).map((r) => r.method)).toEqual(['PUT', 'POST']);
	});

	it('sends one request for a double click', async () => {
		await Promise.all([
			saveToRaindrop(db, userId, itemIds[0]!, {}, options),
			saveToRaindrop(db, userId, itemIds[0]!, {}, options)
		]);
		expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
	});

	it('refuses items without a link, outside the stream, or without a connection', async () => {
		expect(await saveToRaindrop(db, userId, itemIds[2]!, {}, options)).toMatchObject({
			reason: 'no_link'
		});
		expect(await saveToRaindrop(db, userId, 'nope', {}, options)).toMatchObject({
			reason: 'not_found'
		});
		const other = createUser(db, 'other');
		expect(await saveToRaindrop(db, other, itemIds[0]!, {}, options)).toMatchObject({
			reason: 'not_found'
		});
		disconnectRaindrop(db, userId);
		expect(await saveToRaindrop(db, userId, itemIds[0]!, {}, options)).toMatchObject({
			reason: 'not_connected'
		});
		expect(fake.requests.filter((r) => r.path.startsWith('/raindrop'))).toHaveLength(0);
	});
});

describe('failed saves', () => {
	beforeEach(() => connectRaindrop(db, userId, GOOD_TOKEN, options));

	it('are retried after a passing failure, until they get through', async () => {
		fake.failures = [503];
		const result = await saveToRaindrop(db, userId, itemIds[0]!, { tags: ['keep'] }, options);
		expect(result).toMatchObject({ ok: false, reason: 'failed' });
		const failed = raindropSave(db, userId, itemIds[0]!)!;
		expect(failed).toMatchObject({ status: 'failed', attempts: 1 });
		expect(failed.error).toMatch(/tries again/);
		expect(failed.nextAttemptAt).toEqual(new Date(clock.getTime() + 60_000));

		// Not due yet.
		expect(await retryRaindropSaves(db, options)).toEqual({ saved: 0, failed: 0 });

		clock = new Date(clock.getTime() + 60_000);
		expect(await retryRaindropSaves(db, options)).toEqual({ saved: 1, failed: 0 });
		expect(raindropSave(db, userId, itemIds[0]!)).toMatchObject({
			status: 'saved',
			attempts: 2,
			tags: ['keep'],
			nextAttemptAt: null,
			error: null
		});
	});

	it('wait as long as a rate limit asks', async () => {
		fake.failures = [429];
		await saveToRaindrop(db, userId, itemIds[0]!, {}, options);
		expect(raindropSave(db, userId, itemIds[0]!)!.nextAttemptAt).toEqual(
			new Date(clock.getTime() + 120_000)
		);
	});

	it('stop being retried after the last attempt', async () => {
		fake.failures = Array(MAX_SAVE_ATTEMPTS).fill(500);
		await saveToRaindrop(db, userId, itemIds[0]!, {}, options);
		for (let i = 1; i < MAX_SAVE_ATTEMPTS; i++) {
			clock = new Date(clock.getTime() + 13 * 3_600_000);
			await retryRaindropSaves(db, options);
		}
		const save = raindropSave(db, userId, itemIds[0]!)!;
		expect(save).toMatchObject({
			status: 'failed',
			attempts: MAX_SAVE_ATTEMPTS,
			nextAttemptAt: null
		});
		expect(save.error).not.toMatch(/tries again/);
	});

	it('are not retried when Raindrop refuses the request', async () => {
		fake.failures = [400];
		const result = await saveToRaindrop(db, userId, itemIds[0]!, {}, options);
		expect(result).toMatchObject({ ok: false, message: 'Raindrop refused it: bad link' });
		expect(raindropSave(db, userId, itemIds[0]!)!.nextAttemptAt).toBeNull();
	});

	it('wait for a new token when Raindrop rejects the old one, then go through', async () => {
		db.update(integrations)
			.set({ credentials: encryptSecret('revoked', options.key) })
			.run();
		const result = await saveToRaindrop(db, userId, itemIds[0]!, {}, options);
		expect(result).toMatchObject({ ok: false, reason: 'failed' });
		expect(raindropSave(db, userId, itemIds[0]!)!.nextAttemptAt).toBeNull();
		expect(raindropConnection(db, userId)!.lastError).toMatch(/Connect again/);

		await connectRaindrop(db, userId, GOOD_TOKEN, options);
		expect(raindropConnection(db, userId)!.lastError).toBeNull();
		expect(await retryRaindropSaves(db, options)).toEqual({ saved: 1, failed: 0 });
	});

	it('ask to connect again when the server secret changed', async () => {
		const result = await saveToRaindrop(
			db,
			userId,
			itemIds[0]!,
			{},
			{
				...options,
				key: secretKey('a-changed-secret-0123456789abcdef0123')
			}
		);
		expect(result).toMatchObject({ ok: false, reason: 'failed' });
		expect(raindropConnection(db, userId)!.lastError).toMatch(/Connect again/);
	});

	it('cut off while saving are picked up again', async () => {
		db.insert(itemSaves)
			.values({
				userId,
				itemId: itemIds[0]!,
				kind: 'raindrop',
				status: 'saving',
				attempts: 1,
				nextAttemptAt: new Date(clock.getTime() - 1)
			})
			.run();
		expect(await retryRaindropSaves(db, options)).toEqual({ saved: 1, failed: 0 });
	});
});

describe('a rule’s saves', () => {
	it('are queued when the item arrives and sent by the retry', async () => {
		await connectRaindrop(db, userId, GOOD_TOKEN, options);
		createActionRule(db, userId, {
			conditions: [{ type: 'text', field: 'title', value: 'glow' }],
			actions: [{ type: 'raindrop', collectionId: 12, tags: ['glow'] }]
		});
		addItems(db, sourceId, [
			{
				guid: 'd',
				url: 'https://site.test/d',
				title: 'Glow worms',
				publishedAt: new Date('2026-11-13T11:00:00Z')
			}
		]);
		const itemId = stream(db, userId).find((i) => i.title === 'Glow worms')!.itemId;
		expect(raindropSave(db, userId, itemId)).toMatchObject({ status: 'saving', attempts: 0 });
		expect(fake.requests).toEqual([]); // Nothing sent yet.

		clock = new Date(); // Arrivals are stamped with the real time.

		expect(await retryRaindropSaves(db, options)).toEqual({ saved: 1, failed: 0 });
		expect(raindropSave(db, userId, itemId)).toMatchObject({ status: 'saved', attempts: 1 });
		expect(fake.requests.at(-1)!.body).toMatchObject({
			link: 'https://site.test/d',
			tags: ['glow'],
			collection: { $id: 12 }
		});
	});
});

describe('tags', () => {
	it('are trimmed, without empty ones or duplicates', () => {
		expect(cleanTags([' AI ', 'ai', '', 'two  words', 'Svelte'])).toEqual([
			'AI',
			'two words',
			'Svelte'
		]);
		expect(cleanTags(Array.from({ length: 40 }, (_, i) => `t${i}`))).toHaveLength(30);
	});
});

describe('raindropType', () => {
	const item = {
		sourceType: 'rss',
		videoKind: null,
		textSource: null,
		contentExtractedAt: null
	} as Parameters<typeof raindropType>[0];
	it('is a video for YouTube, an article with the article’s own text, and a link otherwise', () => {
		expect(raindropType({ ...item, sourceType: 'youtube', videoKind: 'short' })).toBe('video');
		expect(raindropType({ ...item, textSource: 'article' })).toBe('article');
		expect(raindropType({ ...item, contentExtractedAt: new Date() })).toBe('article');
		expect(raindropType({ ...item, textSource: 'feed' })).toBe('link');
		expect(raindropType(item)).toBe('link');
	});
});
