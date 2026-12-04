import { describe, expect, it } from 'vitest';
import { firstJsonPath, JsonPathError, parseJsonPath, queryJsonPath } from './jsonpath.ts';

const doc = {
	data: {
		posts: [
			{ title: 'One', 'odd key': 1, tags: ['a', 'b'] },
			{ title: 'Two', 'odd key': 2, tags: [] }
		],
		meta: { a: 1, b: 2 }
	}
};

describe('queryJsonPath', () => {
	it('reads names, brackets, indexes and wildcards', () => {
		expect(queryJsonPath(doc, '$')).toEqual([doc]);
		expect(queryJsonPath(doc, '$.data.posts[0].title')).toEqual(['One']);
		expect(queryJsonPath(doc, 'data.posts[1].title')).toEqual(['Two']);
		expect(queryJsonPath(doc, "$['data']['posts'][-1]['odd key']")).toEqual([2]);
		expect(queryJsonPath(doc, '$.data.posts[*].title')).toEqual(['One', 'Two']);
		expect(queryJsonPath(doc, '$.data.posts.*.title')).toEqual(['One', 'Two']);
		expect(queryJsonPath(doc, '$.data.meta.*')).toEqual([1, 2]);
		expect(firstJsonPath(doc, '$.data.posts[0].tags')).toEqual(['a', 'b']);
	});

	it('selects nothing for missing parts', () => {
		expect(queryJsonPath(doc, '$.data.nope.title')).toEqual([]);
		expect(queryJsonPath(doc, '$.data.posts[5]')).toEqual([]);
		expect(queryJsonPath(doc, '$.data.posts.title')).toEqual([]);
		expect(queryJsonPath(null, '$.a')).toEqual([]);
		expect(firstJsonPath(doc, '$.x')).toBeUndefined();
	});

	it('doesn’t read inherited properties', () => {
		expect(queryJsonPath({}, '$.constructor')).toEqual([]);
		expect(queryJsonPath({}, '$.__proto__')).toEqual([]);
	});
});

describe('parseJsonPath', () => {
	it('parses the supported subset', () => {
		expect(parseJsonPath('$.a["b c"][2][*]')).toEqual([
			{ kind: 'name', name: 'a' },
			{ kind: 'name', name: 'b c' },
			{ kind: 'index', index: 2 },
			{ kind: 'wildcard' }
		]);
	});

	it('rejects what it doesn’t support, with a reason', () => {
		for (const path of ['', '$..a', '$.a[?(@.x)]', '$.a[', '$.', '$a', '$.a[1:2]']) {
			expect(() => parseJsonPath(path), path).toThrow(JsonPathError);
		}
	});
});
