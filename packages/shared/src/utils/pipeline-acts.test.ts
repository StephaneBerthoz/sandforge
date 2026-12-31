import { describe, expect, it } from 'vitest';
import { pipelineActs, syncDeletesInTarget } from './pipeline-acts.js';

const SYNCS: Record<string, unknown> = {
  carries: { targetOrgId: 'org-uat', mode: 'delta', propagateDeletes: true },
  copies: { targetOrgId: 'org-uat', mode: 'delta' },
};

const actsOf = (steps: Parameters<typeof pipelineActs>[0]): ReturnType<typeof pipelineActs> =>
  pipelineActs(steps, (id) => SYNCS[id] as never);

describe('the steps of a pipeline a person agrees to before it runs', () => {
  it('names the masking, the rewind and the sync that deletes, in the order they run', () => {
    expect(
      actsOf([
        { id: 's1', name: 'Keep a copy', type: 'backup', config: { orgId: 'org-uat' } },
        { id: 's2', name: 'Back to baseline', type: 'rewind', config: { orgId: 'org-uat' } },
        { id: 's3', name: 'Nightly copy', type: 'sync', config: { configId: 'carries' } },
        { id: 's4', name: 'Mask', type: 'anonymize', config: { orgId: 'org-dev' } },
      ]),
    ).toEqual([
      { stepId: 's2', step: 'Back to baseline', act: 'rewind', orgId: 'org-uat' },
      { stepId: 's3', step: 'Nightly copy', act: 'sync', orgId: 'org-uat' },
      { stepId: 's4', step: 'Mask', act: 'anonymize', orgId: 'org-dev' },
    ]);
  });

  it('asks nothing of a pipeline that reads, seeds, or copies without deleting', () => {
    expect(
      actsOf([
        { id: 's1', name: 'Compare', type: 'compare', config: {} },
        { id: 's2', name: 'Seed', type: 'seed', config: { orgId: 'org-uat' } },
        { id: 's3', name: 'Copy', type: 'sync', config: { configId: 'copies' } },
        { id: 's4', name: 'Copy of one deleted since', type: 'sync', config: { configId: 'gone' } },
        { id: 's5', name: 'Copy of none', type: 'sync', config: {} },
      ]),
    ).toEqual([]);
  });

  it('names a step a definition written by hand leaves without an id, a config or an org', () => {
    expect(actsOf([{ type: 'anonymize' }])).toEqual([{ stepId: '', step: '', act: 'anonymize' }]);
  });
});

describe('a Sync configuration that deletes in its target', () => {
  it('is one that reads what changed and carries the deletions over', () => {
    expect(syncDeletesInTarget({ mode: 'delta', propagateDeletes: true })).toBe(true);
    // Saved so, a run of the whole source deletes nothing.
    expect(syncDeletesInTarget({ mode: 'full', propagateDeletes: true })).toBe(false);
    expect(syncDeletesInTarget({ mode: 'delta' })).toBe(false);
    expect(syncDeletesInTarget(null)).toBe(false);
  });
});
