// The research stage (SI-551): an automatic claim check for the items that matter most to a
// reader. Runs for an item that is one of their top items of the day, in a story with another
// source they follow, while they have checks left today (RESEARCH_DAILY_CAP). A `user` stage: a
// check reads only the reader's feeds, is paid by them and moves only their rank. One per reader
// and story. docs/research.md
import {
	RESEARCH_STAGE,
	researchChat,
	researchFromChat,
	researchSources,
	researchSubject,
	storeResearch,
	wantsResearch,
	type Research
} from '../../services/research.ts';
import { storyReaders } from '../../services/stories.ts';
import { eachUnit, type PipelineStage } from '../stage.ts';

export function researchStage(): PipelineStage {
	return {
		name: RESEARCH_STAGE,
		label: 'Research',
		scope: 'user',
		paid: true,
		defaultEnabled: true,
		run: (context, units) =>
			eachUnit(units, async (unit) => {
				const userId = unit.userIds[0]!;
				const subject = researchSubject(context.db, unit.itemId);
				if (!subject) return { status: 'skipped', note: 'The item is gone.' };
				if (!storyReaders(context.db, unit.itemId, [userId]).length)
					return { status: 'skipped', note: 'Filtered out by the gate' };
				if (!subject.storyId) return { status: 'skipped', note: 'No other source reported it' };
				if (!wantsResearch(context.db, userId, unit.itemId, context.now()))
					return {
						status: 'skipped',
						note: 'Checked already, not a top item, or no checks left today'
					};
				const list = researchSources(context.db, subject, userId);
				if (!list.length) return { status: 'skipped', note: 'No other source to check against' };

				const research = await context.once(unit, 'research', async () => {
					const chat = await context.ai.chat(unit, researchChat(subject, list));
					return researchFromChat(chat.model, chat.content, list);
				});
				storeResearch(context.db, userId, unit.itemId, research, 'auto', context.now());
				return { status: 'done', note: researchNote(research) };
			})
	};
}

export function researchNote(research: Research): string {
	const count = (verdict: string) => research.claims.filter((c) => c.verdict === verdict).length;
	return `${count('supported')} supported, ${count('disputed')} disputed, ${count('unverified')} unverified against ${research.sourceCount} source(s) (${research.model})`;
}
