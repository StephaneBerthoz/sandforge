/**
 * Whether a run of a pipeline a person starts was agreed to, for the steps of
 * it that write over records or delete some (`pipelineActs`).
 *
 * A pipeline that masks a sandbox started at the click on Run, where the
 * DataOps page has the person type the org's name for the same masking. The
 * page and the command line now ask once, before the first step, and hand over
 * the steps they asked about; what the pipeline holds is compared with them
 * here, so that a step added, or a Sync configuration made to delete since the
 * question, is asked about too.
 *
 * A run a schedule or a sandbox refresh starts has nobody to ask: the person
 * who turned its trigger on agreed to it then.
 */

import type { PipelineAct, PipelineActSync } from '@sandforge/shared';
import { pipelineActs } from '@sandforge/shared';

/** The code of a run refused because nobody agreed to what its steps write over or delete. */
export const RUN_NOT_CONFIRMED = 'RUN_NOT_CONFIRMED';

/**
 * The steps of a run that write over or delete and that nobody agreed to.
 *
 * @param steps - The steps of the pipeline to run.
 * @param confirmed - The ids of the steps a person agreed to.
 * @param syncOf - A saved Sync configuration, by its id.
 */
export function actsNotConfirmed(
  steps: Parameters<typeof pipelineActs>[0],
  confirmed: readonly string[] | undefined,
  syncOf: (configId: string) => unknown,
): PipelineAct[] {
  const agreed = new Set(confirmed ?? []);
  return pipelineActs(steps, (id) => syncOf(id) as PipelineActSync | null | undefined).filter(
    (each) => !agreed.has(each.stepId),
  );
}

/** Why the run is refused, and what lifts it. */
export function notConfirmedWords(pipeline: string, acts: readonly PipelineAct[]): string {
  const named = acts.map((each) => `"${each.step}"`).join(', ');
  return (
    `The pipeline "${pipeline}" was not run: ${acts.length === 1 ? 'its step' : 'its steps'} ` +
    `${named} ${acts.length === 1 ? 'writes' : 'write'} over records or ` +
    `${acts.length === 1 ? 'deletes' : 'delete'} some, and nobody agreed to it. Run it again, ` +
    'and answer the question it asks first.'
  );
}
