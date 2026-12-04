// How a check's answer reads and looks on a card (SI-567). Color is never the only signal: every
// answer also has its value in words. docs/checks.md
import { CHECK_APPLIES_THRESHOLD, type Check, type CheckAnswer } from '@hotaru/sdk';

/** Whether a card shows the answer: the check applies to the item. */
export const shows = (answer: Pick<CheckAnswer, 'applies'>) =>
	answer.applies === null || answer.applies >= CHECK_APPLIES_THRESHOLD;

const percent = (value: number) => Math.round(value * 100);

/** What reading and coloring an answer needs of its check. */
export type AnswerCheck = Pick<
	Check,
	'type' | 'low' | 'high' | 'scaleLabels' | 'options' | 'colors'
>;

/** The answer in words: "Yes · 92 %", "Mostly “Left” · 25 of 100", "Optimists · 80 %". */
export function answerText(check: AnswerCheck, answer: CheckAnswer): string {
	if (check.type === 'yesno') {
		const yes = answer.value >= 0.5;
		return `${yes ? check.high : check.low} · ${percent(answer.value)} % ${check.high}`;
	}
	if (check.type === 'scale') {
		const labels = check.scaleLabels ?? [];
		const level = labels[Math.round(answer.value * (labels.length - 1))] ?? '';
		return `${level} · ${percent(answer.value)} of 100`;
	}
	const option = check.options?.[answer.choice ?? -1] ?? 'Unknown option';
	return `${option} · ${percent(answer.value)} %`;
}

/** The colors a choice's options take, in order; later options share the last. */
const OPTION_COLORS = ['var(--chart-2)', 'var(--chart-3)', 'var(--chart-1)', 'var(--lantern)'];
const NEUTRAL = 'var(--ink-3)';

/** Mixes `color` into the neutral ink by `share` (0–1). */
const mix = (color: string, share: number) =>
	`color-mix(in oklch, ${color} ${Math.round(Math.min(1, Math.max(0, share)) * 100)}%, ${NEUTRAL})`;

/**
 * The answer's color. `sides`: sky toward the low end, ember toward the high end, neutral ink in
 * the middle, neither end read as bad. `high_good` and `low_good`: green for the good end, ember
 * for the bad one, lantern between. A choice: one color per option.
 */
export function answerColor(check: AnswerCheck, answer: CheckAnswer): string {
	if (check.type === 'choice')
		return OPTION_COLORS[Math.min(answer.choice ?? 0, OPTION_COLORS.length - 1)]!;
	const v = answer.value;
	if (check.colors === 'sides')
		return v < 0.5 ? mix('var(--chart-2)', (0.5 - v) * 2) : mix('var(--chart-3)', (v - 0.5) * 2);
	const good = check.colors === 'high_good' ? v : 1 - v;
	return good >= 0.5
		? `color-mix(in oklch, var(--chart-1) ${Math.round((good - 0.5) * 200)}%, var(--lantern))`
		: `color-mix(in oklch, var(--chart-3) ${Math.round((0.5 - good) * 200)}%, var(--lantern))`;
}
