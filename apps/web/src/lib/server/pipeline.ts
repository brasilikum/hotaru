import { PIPELINE_STAGES, runtime, type PipelineStage } from '@hotaru/core';

/** The stages the running pipeline uses, or the built-in list when it is turned off. */
export function currentStages(): readonly PipelineStage[] {
	return runtime().pipeline?.stages ?? PIPELINE_STAGES;
}
