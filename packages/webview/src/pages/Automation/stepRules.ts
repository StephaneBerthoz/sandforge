/**
 * The rules of pipeline steps the Automation page reads as the extension
 * reads them, from the shared module they are written in
 * (`pipelineStepRules`): the step types SandForge has and has retired, what
 * an Approval step's configuration may say, the schemas of a Checkpoint and
 * a Rewind step's configurations, and what a Rewind step's confirmation is
 * bound to.
 *
 * A chunk of their own, loaded by stepRulesLoader.ts. That shared module
 * builds its schemas with zod as it loads, so whatever reads a constant of it
 * parses zod and the schemas behind it, 137 kB: the page parsed them before
 * it painted for an Approval step's longest wait, on a first visit with no
 * pipeline open. They now come once the page has painted, and before it
 * paints only when it opens on steps whose verdict reads them.
 */
export {
  APPROVAL_DEFAULT_TIMEOUT_MINUTES,
  APPROVAL_MAX_MESSAGE_LENGTH,
  APPROVAL_MAX_TIMEOUT_MINUTES,
  CHECKPOINT_STEP_DEFAULT_KEEP_DAYS,
  CHECKPOINT_STEP_MAX_KEEP_DAYS,
  approvalDefect,
  isPipelineStepType,
  isRetiredPipelineStepType,
  pipelineCheckpointStepConfigSchema,
  pipelineRewindStepConfigSchema,
  rewindGrantDigest,
} from '@sandforge/shared';
