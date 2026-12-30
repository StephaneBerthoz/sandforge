import { SLICE_REFUSAL } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import type { BackupSet, BackupSlice } from './backupSet.js';
import { restoreOfSet, type RestoreOfSet } from './restoreOfSet.js';

const RESTORED = '2026-01-02T00:00:00.000Z';

function slice(index: number, over: Partial<BackupSlice> = {}): BackupSlice {
  return {
    index,
    rows: 10 * index,
    snapshotId: `set-1-s${index}`,
    state: 'masked',
    masked: 10 * index,
    refused: 0,
    deletedSince: 0,
    nothingToMask: 0,
    sizeUsed: 100,
    ...over,
  };
}

/** A masking set given up: contacts in slices 1 and 2, accounts in slice 3. */
function setOf(over: Partial<BackupSet> = {}, second: Partial<BackupSlice> = {}): BackupSet {
  return {
    setId: 'set-1',
    kind: 'masking',
    orgId: 'org-1',
    organizationId: '00D000000000001AAA',
    size: 100,
    state: 'abandoned',
    startedAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
    requestsSpent: 0,
    objects: [
      { objectApiName: 'Contact', done: true, slices: [slice(1), slice(2, second)] },
      { objectApiName: 'Account', done: true, slices: [slice(3)] },
    ],
    ...over,
  };
}

function restore(
  set: BackupSet | undefined,
  asked: { slices?: number[]; rewriteAll?: boolean; operationId?: string; orgId?: string } = {},
  kept?: { origin?: string; setId?: string; slice?: { index: number } },
): RestoreOfSet {
  return restoreOfSet({ orgId: 'org-1', operationId: 'set-1', ...asked }, kept, {
    sets: { get: (id) => (id === set?.setId ? set : undefined) },
    ways: (setId) => ({ resume: '--resume', abandon: `--abandon ${setId}` }),
    rewriteAll: '--rewrite-all',
  });
}

function read(answer: RestoreOfSet): Extract<RestoreOfSet, { set?: BackupSet }> {
  if ('refused' in answer) throw new Error(answer.refused.message);
  return answer;
}

function refusal(answer: RestoreOfSet): { code: string; message: string } {
  if (!('refused' in answer)) throw new Error('not refused');
  return answer.refused;
}

describe('a restore that names a set of slices', () => {
  it('reads every slice, each from its own snapshot, the object masked last first', () => {
    const { parts, meta, skipped } = read(restore(setOf()));
    expect(parts?.map((part) => [part.objectApiName, part.snapshotId, part.recordCount])).toEqual([
      ['Account', 'set-1-s3', 30],
      ['Contact', 'set-1-s1', 10],
      ['Contact', 'set-1-s2', 20],
    ]);
    expect(meta).toEqual({
      orgId: 'org-1',
      organizationId: '00D000000000001AAA',
      timestamp: '2026-01-01T00:00:00.000Z',
      totalRecords: 60,
      objects: [
        { objectApiName: 'Contact', recordCount: 30 },
        { objectApiName: 'Account', recordCount: 30 },
      ],
    });
    expect(skipped).toEqual([]);
  });

  it('leaves out a slice restored before, unless it is named or every row is asked for', () => {
    const set = setOf({}, { restoredAt: RESTORED });
    const once = read(restore(set));
    expect(once.parts?.map((part) => part.slice?.index)).toEqual([3, 1]);
    expect(once.skipped?.map((one) => one.index)).toEqual([2]);
    expect(once.meta?.totalRecords).toBe(40);
    expect(read(restore(set, { rewriteAll: true })).parts).toHaveLength(3);
    expect(read(restore(set, { slices: [2] })).parts?.map((part) => part.slice?.index)).toEqual([
      2,
    ]);
  });

  it("reads a slice named by its own snapshot as its set's slice", () => {
    const answer = read(
      restore(
        setOf(),
        { operationId: 'set-1-s2' },
        { origin: 'slice', setId: 'set-1', slice: { index: 2 } },
      ),
    );
    expect(answer.parts?.map((part) => part.snapshotId)).toEqual(['set-1-s2']);
  });

  it('refuses a masking still open, naming how it is given up and resumed', () => {
    const { code, message } = refusal(restore(setOf({ state: 'open' })));
    expect(code).toBe(SLICE_REFUSAL.runOpen);
    expect(message).toContain('(--abandon set-1)');
    expect(message).toContain('(--resume)');
  });

  it('refuses a slice the set does not hold, and names those it does', () => {
    const { code, message } = refusal(restore(setOf(), { slices: [2, 9] }));
    expect(code).toBe('SLICE_NOT_FOUND');
    expect(message).toContain('holds no slice 9: its slices are 1, 2, 3.');
  });

  it('refuses a set restored whole already, and names what restores it again', () => {
    const set = setOf({
      objects: [
        { objectApiName: 'Contact', done: true, slices: [slice(1, { restoredAt: RESTORED })] },
      ],
    });
    const { code, message } = refusal(restore(set));
    expect(code).toBe('NOTHING_TO_RESTORE');
    expect(message).toContain(`the last on ${RESTORED}`);
    expect(message).toContain('--rewrite-all restores them again.');
  });

  it('says nothing of a backup that is no set, but for a slice named of it', () => {
    expect(restore(undefined)).toEqual({});
    expect(restore(setOf(), { orgId: 'org-2' })).toEqual({});
    expect(restore(setOf(), { operationId: 'backup-1' }, {})).toEqual({});
    expect(refusal(restore(setOf(), { operationId: 'backup-1', slices: [1] }, {})).code).toBe(
      'NOT_A_SLICE_SET',
    );
  });
});
