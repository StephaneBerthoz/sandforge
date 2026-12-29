import { describe, expect, it } from 'vitest';

import type { MaskedWork } from '../heldBySnapshot.js';
import type { BackupSlice } from './backupSet.js';
import { addToSlice, countsAtFirst, countsNow } from './sliceCounts.js';

const slice = (over: Partial<BackupSlice> = {}): BackupSlice => ({
  index: 1,
  rows: 1000,
  snapshotId: 'set-1-s0001',
  state: 'masking',
  masked: 200,
  refused: 0,
  deletedSince: 0,
  nothingToMask: 0,
  sizeUsed: 1000,
  ...over,
});

/** An object of a run, `keep` records of which hold a value still, `before` of them since the runs before. */
const work = (keep: number, before = 0): MaskedWork => ({
  tally: {
    objectApiName: 'Contact',
    total: 1000,
    masked: 0,
    nothingToMask: 0,
    refused: 0,
    unanswered: 0,
    done: false,
    ...(keep > 0 ? { values: { fields: [], keep, keepIds: [], keepBefore: before } } : {}),
  },
  progress: { objectApiName: 'Contact', done: false, refused: [] },
});

describe('what a write adds to a slice', () => {
  it('is what the tally counted since, the rows that keep a value among those masked', () => {
    const of = work(1, 1);
    const one = slice({ keepAValue: 1 });
    const before = countsNow(of.tally);
    Object.assign(of.tally, { masked: 199, nothingToMask: 3, deletedSince: 2 });
    of.tally.values!.keep = 3;

    addToSlice(one, of, before);

    expect(one).toMatchObject({ masked: 399, nothingToMask: 3, deletedSince: 2, keepAValue: 3 });
  });

  it('is, of the rows a resume read back first, not what the runs before it left', () => {
    const of = work(3, 2);
    const one = slice({ keepAValue: 2 });
    Object.assign(of.tally, { nothingToMask: 5 });

    addToSlice(one, of, countsAtFirst(of.tally));

    expect(one).toMatchObject({ masked: 200, nothingToMask: 5, keepAValue: 3 });
  });

  it('takes off one put back since that was masked whole, and counts the rows still with no answer', () => {
    const of = work(1, 1);
    const one = slice({ keepAValue: 1, unanswered: 4 });
    const before = countsNow(of.tally);
    of.tally.values!.keep = 0;
    of.tally.masked = 1;

    addToSlice(one, of, before);
    expect(one).toMatchObject({ masked: 201 });
    expect(one).not.toHaveProperty('keepAValue');
    expect(one).not.toHaveProperty('unanswered');

    of.progress.unconfirmed = [{ id: '003000000000001AAA', fields: ['Email'], digest: 'a' }];
    addToSlice(one, of, countsNow(of.tally));
    expect(one.unanswered).toBe(1);
  });
});
