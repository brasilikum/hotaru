import { describe, expect, it } from 'vitest';
import { applyItemPatch, mergeStreamPage, reduceItemsEvent, toggleLabel } from './reducers.ts';
import type { StreamItem, StreamResponse } from './schemas.ts';

const NOW = '2026-11-18T10:00:00.000Z';
const state = {
	readAt: null,
	starredAt: null,
	vote: -1,
	voteReason: 'topic',
	labels: [],
	labeledAt: null
} as Pick<StreamItem, 'readAt' | 'starredAt' | 'vote' | 'voteReason' | 'labels' | 'labeledAt'>;

describe('applyItemPatch', () => {
	it('reads on open, stars, and keeps what the patch leaves alone', () => {
		expect(applyItemPatch(state, { opened: true }, NOW)).toEqual({ ...state, readAt: NOW });
		expect(applyItemPatch(state, { starred: true }, NOW).starredAt).toBe(NOW);
		const read = { ...state, readAt: '2026-01-01T00:00:00.000Z' };
		expect(applyItemPatch(read, { read: true }, NOW).readAt).toBe(read.readAt);
		expect(applyItemPatch(read, { read: false }, NOW).readAt).toBeNull();
	});

	it('drops the reason with a new vote, and keeps labels in the server’s order', () => {
		expect(applyItemPatch(state, { vote: 1 }, NOW)).toMatchObject({ vote: 1, voteReason: null });
		expect(applyItemPatch(state, { voteReason: 'clickbait' }, NOW).voteReason).toBe('clickbait');
		expect(applyItemPatch(state, { labels: ['hype', 'signal'] }, NOW)).toMatchObject({
			labels: ['signal', 'hype'],
			labeledAt: NOW
		});
		expect(applyItemPatch(state, { labels: [] }, NOW).labeledAt).toBeNull();
	});

	it('doesn’t change the item it was given', () => {
		applyItemPatch(state, { starred: true }, NOW);
		expect(state.starredAt).toBeNull();
	});
});

describe('toggleLabel', () => {
	it('turns a label on or off in the server’s order', () => {
		expect(toggleLabel(['hype'], 'signal')).toEqual(['signal', 'hype']);
		expect(toggleLabel(['signal', 'hype'], 'signal')).toEqual(['hype']);
	});
});

describe('mergeStreamPage', () => {
	it('appends the next page without items already loaded', () => {
		const a = { itemId: 'a' } as StreamItem;
		const b = { itemId: 'b' } as StreamItem;
		const page = { items: [a, b], nextCursor: null, unreadCount: 0 } as StreamResponse;
		expect(mergeStreamPage([a], page).map((i) => i.itemId)).toEqual(['a', 'b']);
	});
});

describe('reduceItemsEvent', () => {
	it('adds up arrivals', () => {
		expect(reduceItemsEvent(reduceItemsEvent(0, { count: 2 }), { count: 3 })).toBe(5);
	});
});
