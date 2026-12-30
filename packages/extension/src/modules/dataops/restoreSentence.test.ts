import { describe, expect, it } from 'vitest';
import { CopiesLeftToTheirEvent } from './invitedCopies.js';
import { LeftAsHeld } from './leftAsHeld.js';
import { ValuesNotPutBack } from './putBackWithout.js';
import { BackFromTheBin } from './restoreBin.js';
import { NotHeldTally } from './restoreDiff.js';
import { KeptAsChanged } from './restoreKeptChanged.js';
import { restoreSentence, type RestoreDone, type RestoreTallies } from './restoreSentence.js';

const said = (
  done: Partial<RestoreDone>,
  changedSince?: RestoreTallies['changedSince'],
  keptChanged = new KeptAsChanged({ query: async () => ({ records: [] }) }, undefined, undefined),
): string => {
  const notTaken = new ValuesNotPutBack(() => undefined);
  return restoreSentence(
    {
      status: 'success',
      cancelled: false,
      totalRestored: 3,
      totalFailed: 0,
      totalUnchanged: 0,
      onCommandLine: false,
      ...done,
    },
    {
      fromTheBin: new BackFromTheBin(),
      notHeld: new NotHeldTally(),
      notTaken,
      leftAsHeld: new LeftAsHeld(notTaken, () => undefined),
      copiesLeft: new CopiesLeftToTheirEvent(),
      keptChanged,
      changedSince,
    },
  );
};

describe('restoreSentence', () => {
  it('says what a restore put back, and what the org refused', () => {
    expect(said({})).toBe('Rollback completed: 3 records restored');
    expect(said({ status: 'partial', totalFailed: 2 })).toBe(
      'Rollback partial: 3 restored, 2 rejected by the org',
    );
  });

  it('says the rows the org refused of a restore that was stopped', () => {
    expect(said({ status: 'partial', cancelled: true, totalFailed: 2 })).toBe(
      'Rollback cancelled: 3 records restored before the cancel, 2 rejected by the org; the rest ' +
        'still hold the values they had, and the same restore puts them back',
    );
  });

  it('says the records a restore of a Sync run left, and that its run is no longer kept', () => {
    const keptChanged = new KeptAsChanged(
      { query: async () => ({ records: [] }) },
      { runEnd: 0, runNotKept: true, of: {} },
      undefined,
    );
    keptChanged.objects.push({ objectApiName: 'Account', count: 5 });
    expect(said({ status: 'partial', totalUnchanged: 4 }, undefined, keptChanged)).toBe(
      "Rollback partial: 3 records restored; 4 already held the backup's values and were not " +
        'written; 5 changed or deleted since the Sync run were left as they are (the run is no ' +
        'longer kept here, so every record reads as changed since it) unless the restore ' +
        'includes them',
    );
  });

  it('says the records of a masking given what someone typed before it wrote over them', () => {
    expect(said({ totalUnchanged: 1 }, { latest: 2 })).toBe(
      'Rollback completed: 3 records restored; 2 of them had changed between the snapshot and ' +
        "their masking, and hold the values they held last; 1 already held the backup's values " +
        'and were not written',
    );
  });
});
