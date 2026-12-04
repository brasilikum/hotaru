import { describe, expect, it } from 'vitest';
import { draftOf, editable, specOf } from './edit.ts';

describe('editing a view', () => {
	it('fills in the defaults for the form and leaves empty fields out again', () => {
		const draft = draftOf(
			{
				title: 'Spec title',
				blocks: [{ type: 'card_list', about: 'AI' }, { type: 'keyword_cloud' }]
			},
			'Pinned title'
		);
		expect(draft).toEqual({
			title: 'Pinned title',
			blocks: [
				{ type: 'card_list', about: 'AI', sort: 'foryou', limit: 10 },
				{ type: 'keyword_cloud' }
			]
		});
		Object.assign(draft.blocks[0]!, {
			about: ' Svelte ',
			tag: '',
			title: '  ',
			since_days: 14,
			min_signal: null,
			max_hype: Number.NaN,
			unread_only: false
		});
		draft.title = ' Svelte, two weeks ';
		expect(specOf(draft)).toEqual({
			title: 'Svelte, two weeks',
			blocks: [
				{ type: 'card_list', about: 'Svelte', since_days: 14, sort: 'foryou', limit: 10 },
				{ type: 'keyword_cloud' }
			]
		});
	});

	it('changes only what finds items, not what the agent picked or wrote', () => {
		expect(editable({ type: 'card_list', about: 'AI' })).toBe(true);
		expect(editable({ type: 'card_list', item_ids: ['a'] })).toBe(false);
		expect(editable({ type: 'keyword_cloud' })).toBe(true);
		expect(editable({ type: 'table', columns: ['a'], rows: [] })).toBe(false);
	});
});
