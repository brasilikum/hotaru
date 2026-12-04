// The first stage (SI-535): the text every later stage reads. Free: it fetches pages and
// transcripts, but calls no model. docs/extraction.md
import { HostPool } from '../../feeds/pool.ts';
import { extractItemText, type ItemTextOptions } from '../../services/item-text.ts';
import { eachUnit, type PipelineStage } from '../stage.ts';

const LABELS = {
	article: 'Article',
	feed: 'Feed text',
	transcript: 'Transcript',
	description: 'Description'
} as const;

/**
 * The `extract` stage. Its own host pool keeps it polite: two pages per site at once, a
 * quarter second apart, whatever else the batch has.
 */
export function extractStage(options: Omit<ItemTextOptions, 'signal' | 'now'> = {}): PipelineStage {
	const pool = options.pool ?? new HostPool({ concurrency: 4, perHost: 2 });
	return {
		name: 'extract',
		label: 'Extract text',
		scope: 'item',
		paid: false,
		defaultEnabled: true,
		run: (context, units) =>
			eachUnit(units, async (unit) => {
				const result = await extractItemText(context.db, unit.itemId, {
					...options,
					pool,
					signal: context.signal,
					now: context.now
				});
				if (!result) return { status: 'skipped', note: 'The item is gone.' };
				const words = `${result.wordCount.toLocaleString('en-US')} words`;
				const kind = LABELS[result.source] + (result.generated ? ' (automatic captions)' : '');
				return {
					status: 'done',
					note: [kind, words, result.failure].filter(Boolean).join(' · ')
				};
			})
	};
}
