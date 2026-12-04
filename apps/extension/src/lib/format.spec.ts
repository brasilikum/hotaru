import { afterEach, describe, expect, it, vi } from 'vitest';
import { feedFacts, feedName } from './format.ts';
import type { Feed } from './messages.ts';

const feed = (over: Partial<Feed> = {}): Feed => ({
	url: 'https://a.test/feed',
	type: 'rss',
	format: 'rss',
	title: 'A blog',
	itemCount: 12,
	newestItemAt: '2026-11-01T10:00:00.000Z',
	subscriptionId: null,
	...over
});
const now = new Date('2026-11-19T12:00:00Z');

describe('feedFacts', () => {
	it('says the kind, the number of items and the last post', () => {
		expect(feedFacts(feed(), now, 'en-GB')).toEqual({
			summary: 'RSS · 12 items',
			last: 'Last post 1 Nov 2026',
			quiet: false
		});
		expect(feedFacts(feed({ type: 'youtube', format: 'atom', itemCount: 1 }), now).summary).toBe(
			'YouTube · 1 item'
		);
	});

	describe('in a far time zone', () => {
		afterEach(() => vi.unstubAllEnvs());

		it('dates the last post by the day where the reader is, not in UTC', () => {
			vi.stubEnv('TZ', 'Pacific/Kiritimati'); // UTC+14
			expect(feedFacts(feed({ newestItemAt: '2026-11-01T12:00:00.000Z' }), now, 'en-GB').last).toBe(
				'Last post 2 Nov 2026'
			);
			vi.stubEnv('TZ', 'Pacific/Pago_Pago'); // UTC-11
			expect(feedFacts(feed({ newestItemAt: '2026-11-01T08:00:00.000Z' }), now, 'en-GB').last).toBe(
				'Last post 31 Oct 2026'
			);
		});
	});

	it('calls a feed quiet after half a year without a post, or without any', () => {
		expect(feedFacts(feed({ newestItemAt: '2026-04-01T00:00:00.000Z' }), now).quiet).toBe(true);
		expect(feedFacts(feed({ newestItemAt: undefined, itemCount: 0 }), now)).toMatchObject({
			last: 'No posts yet',
			quiet: true
		});
	});
});

describe('feedName', () => {
	it('falls back to the address without its scheme', () => {
		expect(feedName(feed({ title: ' ' }))).toBe('a.test/feed');
		expect(feedName(feed())).toBe('A blog');
	});
});
