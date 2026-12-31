import { describe, expect, it } from 'vitest';
import type { PipelineDefinition, PipelineSyncConfigInfo } from '@sandforge/shared';
import { actsToConfirm } from './runActs';

const SYNCS: PipelineSyncConfigInfo[] = [
  {
    id: 'carries',
    name: 'Accounts',
    valid: true,
    targetOrgId: 'org-dev',
    deletes: { carried: true },
  },
  { id: 'byId', name: 'Old', valid: true, targetOrgId: 'org-dev', deletes: { byId: ['Case'] } },
  { id: 'copies', name: 'Leads', valid: true, targetOrgId: 'org-dev' },
];

const pipelineOf = (...configIds: string[]): Pick<PipelineDefinition, 'steps'> => ({
  steps: configIds.map((configId, index) => ({
    id: `s${index}`,
    name: configId,
    type: 'sync' as const,
    config: { configId },
    continueOnError: false,
  })),
});

describe('the steps a click on Run asks about', () => {
  it('holds the Sync that deletes, as the extension describes it, and no other', () => {
    const told = { act: 'sync', orgId: 'org-dev' };
    expect(actsToConfirm(pipelineOf('copies', 'carries', 'byId'), SYNCS)).toEqual([
      { ...told, stepId: 's1', step: 'carries', deletes: { carried: true } },
      { ...told, stepId: 's2', step: 'byId', deletes: { byId: ['Case'] } },
    ]);
  });

  it('holds none while the extension has not described the configurations: it refuses the run then', () => {
    expect(actsToConfirm(pipelineOf('carries'), undefined)).toEqual([]);
  });
});
