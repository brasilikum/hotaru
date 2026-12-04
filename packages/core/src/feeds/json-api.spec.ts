import { describe, expect, it } from 'vitest';
import { DiscoveryError } from './discover.ts';
import { FeedFetchError } from './http.ts';
import {
	apiRequestUrl,
	apiSourceUrl,
	normalizeApiMapping,
	parseApiDocument,
	type ApiMapping
} from './json-api.ts';

const fetchedAt = new Date('2026-11-20T12:00:00Z');
const parse = (body: unknown, mapping: ApiMapping) =>
	parseApiDocument(JSON.stringify(body), mapping, { baseUrl: 'https://api.test/v1/', fetchedAt });

describe('normalizeApiMapping', () => {
	it('trims, drops empty fields and defaults the items to the whole answer', () => {
		expect(normalizeApiMapping({ fields: { title: ' $.name ', url: '', id: null } })).toEqual({
			items: '$',
			fields: { title: '$.name' }
		});
	});

	it('needs a title or a link, and valid paths', () => {
		expect(() => normalizeApiMapping({ items: '$.x', fields: { date: '$.d' } })).toThrow(
			DiscoveryError
		);
		expect(() => normalizeApiMapping({ items: '$..x', fields: { title: '$.t' } })).toThrow(
			/recursive descent/
		);
	});
});

describe('apiSourceUrl', () => {
	const mapping = normalizeApiMapping({ items: '$.posts', fields: { title: '$.title' } });

	it('stands for the address and the mapping', () => {
		const url = apiSourceUrl('https://api.test/posts?x=1#old', mapping);
		expect(url).toMatch(/^https:\/\/api\.test\/posts\?x=1#hotaru-mapping=[\da-f]{12}$/);
		expect(apiSourceUrl('https://api.test/posts?x=1', mapping)).toBe(url);
		expect(
			apiSourceUrl('https://api.test/posts?x=1', { ...mapping, fields: { title: '$.name' } })
		).not.toBe(url);
		expect(apiRequestUrl(url)).toBe('https://api.test/posts?x=1');
	});
});

describe('parseApiDocument', () => {
	it('maps the fields of each item', () => {
		const { items } = parse(
			{
				data: {
					posts: [
						{
							id: 7,
							attributes: { name: 'Hello', body: 'Line one\n\nLine two' },
							link: '/posts/7?utm_source=x',
							created: 1_763_640_000,
							by: { name: 'Jane' },
							cover: [{ url: 'https://img.test/7.jpg' }]
						},
						{
							id: 8,
							attributes: { name: '<b>Bold</b> news', body: '<p>Already <em>HTML</em></p>' },
							link: 'https://site.test/8',
							created: '2025-11-20T09:00:00Z'
						}
					]
				}
			},
			{
				items: '$.data.posts',
				fields: {
					id: '$.id',
					title: '$.attributes.name',
					content: '$.attributes.body',
					url: '$.link',
					date: '$.created',
					author: '$.by',
					image: '$.cover'
				}
			}
		);
		expect(items).toHaveLength(2);
		expect(items[0]).toMatchObject({
			guid: '7',
			title: 'Hello',
			url: 'https://api.test/posts/7',
			author: 'Jane',
			imageUrl: 'https://img.test/7.jpg',
			publishedAt: new Date(1_763_640_000 * 1000)
		});
		expect(items[0]!.content).toContain('<p>Line one</p>');
		expect(items[1]).toMatchObject({ guid: '8', title: 'Bold news' });
		expect(items[1]!.content).toContain('<em>HTML</em>');
	});

	it('takes wildcard results as the items, and the answer itself as the list', () => {
		const mapping = { items: '$.groups[*].entries[*]', fields: { title: '$.t' } };
		const { items } = parse(
			{ groups: [{ entries: [{ t: 'A' }] }, { entries: [{ t: 'B' }] }] },
			mapping
		);
		expect(items.map((i) => i.title).sort()).toEqual(['A', 'B']);
		expect(parse([{ t: 'Top' }], { items: '$', fields: { title: '$.t' } }).items[0]!.title).toBe(
			'Top'
		);
	});

	it('fails with `mapping` when the items path finds nothing, `parse` for non-JSON', () => {
		expect(() => parse({ other: [] }, { items: '$.posts', fields: { title: '$.t' } })).toThrow(
			expect.objectContaining({ kind: 'mapping' })
		);
		expect(() =>
			parseApiDocument(
				'<html>',
				{ items: '$', fields: { title: '$.t' } },
				{
					baseUrl: 'https://api.test/',
					fetchedAt
				}
			)
		).toThrow(FeedFetchError);
	});

	it('gives an empty list no items, without failing', () => {
		expect(parse({ posts: [] }, { items: '$.posts', fields: { title: '$.t' } }).items).toEqual([]);
	});
});
