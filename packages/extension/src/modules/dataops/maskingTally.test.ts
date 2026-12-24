import { describe, expect, it } from 'vitest';

import { RUN_CANCELLED } from '../forge/forgeAudit.js';
import {
  leftByObject,
  maskingAuditCounts,
  maskingAuditOutcome,
  maskingResultObjects,
  maskingStatus,
  maskingTotals,
  type MaskingTally,
} from './maskingTally.js';

/** What a run did to `objectApiName`, read to its end unless told. */
function tallyOf(objectApiName: string, counts: Partial<MaskingTally> = {}): MaskingTally {
  return {
    objectApiName,
    total: 0,
    masked: 0,
    nothingToMask: 0,
    refused: 0,
    unanswered: 0,
    done: true,
    ...counts,
  };
}

describe('the tally of a masking run', () => {
  it('counts as not masked the rows refused, those with no answer, and those it never reached', () => {
    const stopped = tallyOf('Contact', {
      total: 10,
      masked: 3,
      nothingToMask: 1,
      refused: 2,
      unanswered: 1,
      done: false,
    });

    expect(maskingTotals([stopped])).toEqual({
      recordsProcessed: 4,
      recordsFailed: 2,
      recordsNotMasked: 6,
    });
    expect(leftByObject([stopped, tallyOf('Lead', { total: 1, masked: 1 })])).toBe('Contact 6');
    expect(maskingResultObjects([stopped])).toEqual([
      { objectApiName: 'Contact', total: 10, processed: 4, failed: 2, notMasked: 6 },
    ]);
  });

  it('is a success only when no row was left, a failure when none was done', () => {
    expect(maskingStatus([tallyOf('Contact', { total: 2, masked: 2 })], false)).toBe('success');
    expect(maskingStatus([tallyOf('Contact', { total: 2, masked: 1, refused: 1 })], false)).toBe(
      'partial',
    );
    expect(maskingStatus([tallyOf('Contact', { total: 2, refused: 2 })], false)).toBe('failure');
  });

  it('is recorded as stopped when a cancel came before any row, and cancelled after', () => {
    const none = [tallyOf('Contact', { total: 2, done: false })];
    const some = [tallyOf('Contact', { total: 2, masked: 1, done: false })];

    expect(maskingAuditOutcome(none, 'partial', true)).toEqual({
      outcome: 'stopped',
      code: RUN_CANCELLED,
    });
    expect(maskingAuditOutcome(some, 'partial', true)).toEqual({ outcome: 'cancelled' });
    expect(maskingAuditCounts(some)).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', updated: 1, failed: 0, notSent: 1 }),
    ]);
  });
});
