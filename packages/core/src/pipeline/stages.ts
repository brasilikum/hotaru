import type { PipelineStage } from './stage.ts';
import { dedupeStage } from './stages/dedupe.ts';
import { extractStage } from './stages/extract.ts';
import { gateStage } from './stages/gate.ts';
import { keywordsStage } from './stages/keywords.ts';
import { researchStage } from './stages/research.ts';
import { summarizeStage } from './stages/summarize.ts';

/**
 * The stages every new item goes through, in order. Each one is its own issue and adds itself
 * here: extract (SI-535), gate (SI-539), keywords (SI-537), dedupe (SI-540), summarize (SI-536),
 * score (SI-541), research (SI-551).
 * While the list is empty, the pipeline queues nothing.
 */
export const PIPELINE_STAGES: readonly PipelineStage[] = [
	extractStage(),
	gateStage(),
	keywordsStage(),
	dedupeStage(),
	summarizeStage(),
	// After dedupe, which puts the item in its story, and the gate, which scores it (SI-551).
	researchStage()
];
