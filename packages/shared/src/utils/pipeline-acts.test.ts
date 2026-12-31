import { describe, expect, it } from 'vitest';
import { pipelineActs, syncActOf, syncDeletesInTarget, syncDeletesOf } from './pipeline-acts.js';

const SYNCS: Record<string, unknown> = {
  carries: { targetOrgId: 'org-uat', mode: 'delta', propagateDeletes: true },
  copies: {
    targetOrgId: 'org-uat',
    mode: 'delta',
    objects: [{ objectApiName: 'Account', operation: 'upsert' }],
  },
  byId: {
    targetOrgId: 'org-uat',
    mode: 'full',
    objects: [
      { objectApiName: 'Contact', operation: 'insert' },
      { objectApiName: 'Account', operation: 'delete' },
    ],
  },
};

const actsOf = (steps: Parameters<typeof pipelineActs>[0]): ReturnType<typeof pipelineActs> =>
  pipelineActs(steps, (id) => syncActOf(SYNCS[id]));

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
      {
        stepId: 's3',
        step: 'Nightly copy',
        act: 'sync',
        orgId: 'org-uat',
        deletes: { carried: true },
      },
      { stepId: 's4', step: 'Mask', act: 'anonymize', orgId: 'org-dev' },
    ]);
  });

  it('names the sync that deletes the records holding the ids of its source, with their objects', () => {
    expect(
      actsOf([{ id: 's1', name: 'Clean', type: 'sync', config: { configId: 'byId' } }]),
    ).toEqual([
      {
        stepId: 's1',
        step: 'Clean',
        act: 'sync',
        orgId: 'org-uat',
        deletes: { byId: ['Account'] },
      },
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

describe('what a Sync configuration deletes in its target', () => {
  it('is what its source deleted, the records of the objects it deletes by id, or both', () => {
    const objects = [
      { objectApiName: 'Account', operation: 'delete' },
      { objectApiName: 'Contact', operation: 'upsert' },
      { objectApiName: 'Case', operation: 'delete' },
      { objectApiName: 'Account', operation: 'delete' },
    ];
    expect(syncDeletesOf({ mode: 'delta', propagateDeletes: true, objects })).toEqual({
      carried: true,
      byId: ['Account', 'Case'],
    });
    expect(syncDeletesOf({ mode: 'full', objects })).toEqual({ byId: ['Account', 'Case'] });
    expect(syncDeletesOf({ mode: 'delta', propagateDeletes: true })).toEqual({ carried: true });
    expect(syncDeletesOf({ mode: 'full', objects: [objects[1]] })).toBeUndefined();
  });

  it('is nothing for one that does not read, as a file written by hand can hold', () => {
    expect(syncDeletesOf(undefined)).toBeUndefined();
    expect(syncDeletesOf({ objects: 'Account' })).toBeUndefined();
    expect(syncDeletesOf({ objects: [null, 'Account', { operation: 'delete' }] })).toBeUndefined();
    expect(syncActOf(undefined)).toBeUndefined();
  });
});
