import { describe, expect, it } from 'vitest';
import type { SyncRemovalResult } from '@sandforge/shared';
import { syncRemovalTitleKey } from './syncRemovalTitle';

const object = (keptChanged = 0): SyncRemovalResult['objects'][number] => ({
  objectApiName: 'Account',
  planned: 2,
  deleted: 2 - keptChanged,
  alreadyGone: 0,
  keptChanged,
  keptDependents: 0,
  refused: 0,
  heldBy: [],
  unchecked: [],
  reasons: [],
});

const removal = (over: Partial<SyncRemovalResult> = {}): SyncRemovalResult => ({
  runId: 'run-1',
  status: 'partial',
  includeChanged: false,
  objects: [object()],
  finishedAt: '2026-10-14T09:00:00.000Z',
  ...over,
});

const call = { objectApiName: 'Account', rows: 2, said: 'stays named' };

describe('syncRemovalTitleKey', () => {
  it('names a call or a job left open once every record named went', () => {
    const open = removal({ inFlightCall: { ...call, settled: false } });

    expect(syncRemovalTitleKey(open, 0)).toBe('runRemoval.sync.resultLeftOpen');
    expect(syncRemovalTitleKey(removal(), 1)).toBe('runRemoval.sync.resultLeftOpen');
  });

  it('names what was not given back when nothing else is left', () => {
    const settled = { ...call, settled: true };

    expect(syncRemovalTitleKey(removal({ restored: [], inFlightCall: settled }), 0)).toBe(
      'runRemoval.sync.resultNotGivenBack',
    );
    expect(syncRemovalTitleKey(removal({ undeleted: [] }), 0)).toBe(
      'runRemoval.sync.resultNotGivenBack',
    );
  });

  it('leaves the title of its status to a removal that left records of the run, and to a success', () => {
    const open = { ...call, settled: false };

    expect(
      syncRemovalTitleKey(removal({ objects: [object(1)], inFlightCall: open }), 0),
    ).toBeUndefined();
    expect(syncRemovalTitleKey(removal({ status: 'success' }), 0)).toBeUndefined();
    expect(syncRemovalTitleKey(removal(), 0)).toBeUndefined();
  });
});
