import type { PipelineStep } from '../types/automation.types.js';

/**
 * What a pipeline's step does to an org that its own page, or its own command,
 * has a person agree to first: it writes over records (`anonymize`), deletes
 * some (`sync`, whose configuration carries over the source's deletions), or
 * both (`rewind`).
 */
export type PipelineActKind = 'anonymize' | 'sync' | 'rewind';

/** A step a run of the pipeline waits on a person's word for. */
export interface PipelineAct {
  /** The step's id; empty for one a definition written by hand gives none. */
  stepId: string;
  /** The step's name. */
  step: string;
  act: PipelineActKind;
  /** The org it writes over or deletes in, by its registered id; absent when the step names none. */
  orgId?: string;
}

/** What is read of a saved Sync configuration to tell a step that deletes. */
export interface PipelineActSync {
  targetOrgId?: unknown;
  mode?: unknown;
  propagateDeletes?: unknown;
}

/** Whether a run of the Sync configuration deletes in its target what its source deleted. */
export function syncDeletesInTarget(config: PipelineActSync | null | undefined): boolean {
  return config?.mode === 'delta' && config.propagateDeletes === true;
}

/** `value` when it is a word; nothing otherwise. */
const wordOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/**
 * The steps of a pipeline that write over or delete, in the order they run:
 * what the Automation page, the command line and the extension each ask a
 * person about once, before the first step. Read from one place, so that the
 * question names the steps the run is refused for want of an answer to.
 *
 * Restore and Delete run from their own pages and are refused in a pipeline,
 * so no run waits on a word for them. Neither does it for a Seed step, nor for
 * a Sync step that deletes nothing: their pages ask for none either.
 *
 * @param steps - The pipeline's steps.
 * @param syncOf - A saved Sync configuration, by its id; nothing when none is saved under it.
 */
export function pipelineActs(
  steps: ReadonlyArray<Partial<Pick<PipelineStep, 'id' | 'name' | 'config'>> & { type: string }>,
  syncOf: (configId: string) => PipelineActSync | null | undefined,
): PipelineAct[] {
  return steps.flatMap((step): PipelineAct[] => {
    const config = step.config ?? {};
    const told = { stepId: step.id ?? '', step: step.name ?? '' };
    if (step.type === 'anonymize' || step.type === 'rewind') {
      const orgId = wordOf(config['orgId']);
      return [{ ...told, act: step.type, ...(orgId !== undefined ? { orgId } : {}) }];
    }
    if (step.type !== 'sync') return [];
    const configId = wordOf(config['configId']);
    const saved = configId === undefined ? undefined : syncOf(configId);
    if (!syncDeletesInTarget(saved)) return [];
    const orgId = wordOf(saved?.targetOrgId);
    return [{ ...told, act: 'sync', ...(orgId !== undefined ? { orgId } : {}) }];
  });
}
