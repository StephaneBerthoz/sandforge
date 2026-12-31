import type { PipelineAct, PipelineDefinition, PipelineSyncConfigInfo } from '@sandforge/shared';
import { pipelineActs } from '@sandforge/shared';

/**
 * The steps of a pipeline a click on Run asks about first: those that write
 * over records or delete some, read as the extension reads them before it
 * runs the pipeline.
 */
export function actsToConfirm(
  pipeline: Pick<PipelineDefinition, 'steps'>,
  syncConfigs: readonly PipelineSyncConfigInfo[] | undefined,
): PipelineAct[] {
  return pipelineActs(pipeline.steps, (configId) => {
    const config = syncConfigs?.find((each) => each.id === configId);
    return config?.deletes === true
      ? { targetOrgId: config.targetOrgId, mode: 'delta', propagateDeletes: true }
      : undefined;
  });
}
