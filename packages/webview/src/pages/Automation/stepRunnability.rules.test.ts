import { describe, it, expect, vi } from 'vitest';
import { PIPELINE_STEP_TYPES, RETIRED_PIPELINE_STEP_TYPES } from '@sandforge/shared';
import type { PipelineStep, PipelineStepType } from '@sandforge/shared';

/*
 * The page waits for the rules of pipeline steps by the types of the steps it
 * shows (`readsStepRules`), before any verdict is given: a verdict that read
 * them on a type it does not name would be given without them, and throw.
 * Read here with the rules never loaded, each verdict as deep as a step can
 * take it: its org connected, a development org, every field set.
 */

/** A step of `type` whose verdict goes as far as its configuration lets it. */
function deepStep(type: string): PipelineStep {
  return {
    id: `step-${type}`,
    name: type,
    type: type as PipelineStepType,
    config: {
      orgId: 'org-1',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      checkpointId: 'ck-20261030-020000-abcd',
      maxRecords: 100,
      mode: 'everything',
      templateId: 'tpl-1',
      configId: 'config-1',
      objects: ['Account'],
      types: ['ApexClass'],
      checks: ['apiLimits'],
      message: 'Go on?',
      seconds: 5,
    },
    condition: { field: 'previousStep.status', operator: 'eq', value: 'success' },
    continueOnError: false,
  };
}

describe('the step types whose verdict reads the rules of pipeline steps', () => {
  it('are the types the page waits for the rules by, and no other', async () => {
    vi.resetModules();
    const { readsStepRules, stepBlocker } = await import('./stepRunnability');
    const { loadedStepRules } = await import('./stepRulesLoader');
    expect(loadedStepRules()).toBeUndefined();

    const types = [...PIPELINE_STEP_TYPES, ...RETIRED_PIPELINE_STEP_TYPES, 'teleport'];
    const read = types.filter((type) => {
      try {
        stepBlocker(deepStep(type), new Set(['org-1', 'org-2']), {
          steps: [deepStep('precheck'), deepStep('approval'), deepStep(type)],
          index: 2,
          savedSteps: [deepStep(type)],
          rewindSteps: [],
          tierOf: () => 'development',
        });
        return false;
      } catch (error) {
        if (error instanceof Error && /read before they were loaded/.test(error.message)) {
          return true;
        }
        throw error;
      }
    });

    expect(read.sort()).toEqual(types.filter(readsStepRules).sort());
    expect(read.sort()).toEqual(
      ['approval', 'checkpoint', 'rewind', ...RETIRED_PIPELINE_STEP_TYPES, 'teleport'].sort(),
    );
  });
});
