import { describe, expect, it } from 'vitest';
import { deviceLabel, keyBytes, subscribeProblem, testSummary } from './push.ts';
import { isPushPayload, notificationText, safePath, type PushPayload } from './text.ts';

const push = (patch: Partial<PushPayload> = {}): PushPayload => ({
	kind: 'items',
	count: 1,
	items: [{ id: 'i1', title: 'Fireflies glow cold' }],
	sources: ['s1'],
	sourceTitle: 'Nature Notes',
	url: '/items/i1',
	...patch
});

describe('the notification for a push', () => {
	it('names the item and its source, and opens the item', () => {
		expect(notificationText(push())).toEqual({
			title: 'Fireflies glow cold',
			body: 'Nature Notes',
			tag: 'hotaru-items',
			data: {
				kind: 'items',
				count: 1,
				sources: ['s1'],
				sourceTitle: 'Nature Notes',
				url: '/items/i1'
			}
		});
	});

	it('groups several items: how many, from how many sources, and opens the stream', () => {
		const text = notificationText(
			push({
				count: 5,
				items: [
					{ id: '1', title: 'One' },
					{ id: '2', title: 'Two' },
					{ id: '3', title: 'Three' }
				],
				sources: ['s1', 's2', 's3'],
				sourceTitle: null,
				url: '/'
			})
		);
		expect(text.title).toBe('5 new items from 3 sources');
		expect(text.body).toBe('One\nTwo\nThree\nand 2 more');
		expect(text.data.url).toBe('/');
	});

	it('names the one source of several items', () => {
		const text = notificationText(
			push({
				count: 2,
				items: [
					{ id: '1', title: 'A' },
					{ id: '2', title: 'B' }
				],
				url: '/'
			})
		);
		expect(text.title).toBe('2 new items from Nature Notes');
		expect(text.body).toBe('A\nB');
	});

	it('folds a new push into the one still on screen', () => {
		const first = notificationText(push());
		const next = notificationText(
			push({
				items: [{ id: 'i2', title: 'Moths too' }],
				sources: ['s2'],
				sourceTitle: 'Moth Weekly',
				url: '/items/i2'
			}),
			first.data
		);
		expect(next.title).toBe('2 new items from 2 sources');
		expect(next.body).toBe('Moths too\nand 1 more');
		expect(next.data).toMatchObject({ count: 2, sources: ['s1', 's2'], url: '/' });
		// The same source twice still names it.
		const same = notificationText(push({ items: [{ id: 'i3', title: 'Again' }] }), first.data);
		expect(same.title).toBe('2 new items from Nature Notes');
	});

	it('has its own text for a test, which doesn’t fold', () => {
		const text = notificationText(
			push({ kind: 'test', count: 0, items: [], url: '/settings/notifications' })
		);
		expect(text).toMatchObject({ title: 'Notifications work', tag: 'hotaru-test' });
		expect(text.data.url).toBe('/settings/notifications');
	});

	it('opens only pages of the app', () => {
		expect(safePath('/items/1')).toBe('/items/1');
		expect(safePath('https://evil.example/')).toBe('/');
		expect(safePath('//evil.example/')).toBe('/');
		expect(safePath(undefined)).toBe('/');
	});

	it('recognizes the payloads it understands', () => {
		expect(isPushPayload(push())).toBe(true);
		expect(isPushPayload({ title: 'Something else' })).toBe(false);
		expect(isPushPayload(null)).toBe(false);
	});
});

describe('a device’s name', () => {
	it('says browser and system', () => {
		const iphone =
			'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
		const ipad =
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
		const chromeAndroid =
			'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';
		const edge =
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0';
		const firefox =
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 15.0; rv:140.0) Gecko/20100101 Firefox/140.0';
		expect(deviceLabel(iphone, 5)).toBe('Safari on iPhone');
		expect(deviceLabel(ipad, 5)).toBe('Safari on iPad');
		expect(deviceLabel(ipad, 0)).toBe('Safari on Mac');
		expect(deviceLabel(chromeAndroid, 5)).toBe('Chrome on Android');
		expect(deviceLabel(edge, 0)).toBe('Edge on Windows');
		expect(deviceLabel(firefox, 0)).toBe('Firefox on Mac');
	});
});

describe('the server key', () => {
	it('turns from base64url into bytes', () => {
		expect([...keyBytes('AQID_-8')]).toEqual([1, 2, 3, 255, 239]);
	});
});

describe('the test button’s answer', () => {
	const result = (
		status: 'sent' | 'gone' | 'failed',
		label: string,
		httpStatus: number | null,
		reason: string | null
	) => ({
		deviceId: label,
		label,
		status,
		httpStatus,
		reason
	});

	it('says how many took it, and each push service’s answer when one didn’t', () => {
		expect(
			testSummary({
				sent: 2,
				results: [result('sent', 'A', 201, null), result('sent', 'B', 201, null)]
			})
		).toBe('Sent to 2 devices. It can take a few seconds.');
		expect(
			testSummary({
				sent: 1,
				results: [
					result('sent', 'Chrome on Mac', 201, null),
					result('failed', 'Safari on iPhone', 403, 'BadJwtToken'),
					result('gone', 'Old laptop', 410, null)
				]
			})
		).toBe(
			'Sent to 1 of 3 devices. Safari on iPhone: HTTP 403 BadJwtToken Old laptop: its subscription has ended, removed (HTTP 410)'
		);
		expect(
			testSummary({
				sent: 0,
				results: [result('failed', 'Edge on Windows', null, 'Couldn’t reach the push service')]
			})
		).toBe('No device took it. Edge on Windows: Couldn’t reach the push service');
	});
});

describe('a refused subscription', () => {
	it('points Brave users to its push setting', () => {
		const brave = new DOMException('Registration failed - push service error', 'AbortError');
		expect(subscribeProblem(brave, true)).toMatch(/brave:\/\/settings\/privacy/);
		expect(
			subscribeProblem(
				new DOMException('Registration failed - push service error', 'AbortError'),
				false
			)
		).toMatch(/Use Google services for push messaging/);
		expect(subscribeProblem(new Error('The service worker isn’t running.'), false)).toBeNull();
	});
});
