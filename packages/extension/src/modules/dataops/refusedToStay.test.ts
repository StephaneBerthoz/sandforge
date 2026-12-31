import { describe, expect, it } from 'vitest';

import type { MaskingTally } from './maskingTally.js';
import {
  comesAgain,
  noteRefused,
  noteTextsAlone,
  refusedToStay,
  withRefusedToStay,
} from './refusedToStay.js';

function tally(): MaskingTally {
  return {
    objectApiName: 'Contact',
    total: 10,
    masked: 0,
    nothingToMask: 0,
    refused: 0,
    unanswered: 0,
    done: true,
  };
}

const refusal = (statusCode: string, message = 'words of the org') => ({
  statusCode,
  message,
  fields: [],
});

describe('the records a resume would have refused again', () => {
  it('are those refused for what they hold or what was written', () => {
    for (const code of [
      'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      'DUPLICATE_VALUE',
      'STRING_TOO_LONG',
      'REQUIRED_FIELD_MISSING',
      'INVALID_EMAIL_ADDRESS',
      'INSUFFICIENT_ACCESS_OR_READONLY',
      'DUPLICATES_DETECTED',
    ]) {
      expect(comesAgain(refusal(code)), code).toBe(true);
    }
  });

  it('and not those the org could not write at that moment, or in that call', () => {
    for (const code of [
      'UNABLE_TO_LOCK_ROW',
      'STORAGE_LIMIT_EXCEEDED',
      'SERVER_UNAVAILABLE',
      'REQUEST_LIMIT_EXCEEDED',
      'UNKNOWN_EXCEPTION',
      'CHANGED_SINCE_SENT',
      'ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE',
      'MAY_BE_WRITTEN_THEN_CHANGED',
    ]) {
      expect(comesAgain(refusal(code)), code).toBe(false);
    }
    expect(
      comesAgain(
        refusal(
          'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
          'ContactGuard: execution of BeforeUpdate caused by: System.LimitException: Too many SOQL queries: 101',
        ),
      ),
    ).toBe(false);
  });

  it('are counted, every refused record named by its Id', () => {
    const of = tally();
    noteRefused(of, '003000000000001AAA', [refusal('DUPLICATE_VALUE')]);
    noteRefused(of, '003000000000002AAA', [refusal('UNABLE_TO_LOCK_ROW')]);
    noteRefused(of, undefined, undefined);

    expect(of.refusedIds).toEqual(['003000000000001AAA', '003000000000002AAA']);
    expect(refusedToStay([of, tally()])).toBe(1);
  });

  it('are not those the org refused any change of: a resume does not have them, and they are named all the same', () => {
    const of = tally();

    expect(noteRefused(of, '0D5000000000001AAA', [refusal('INVALID_OPERATION')])).toBe(false);
    expect(noteRefused(of, '0D5000000000002AAA', [refusal('DUPLICATE_VALUE')])).toBe(true);

    expect(of).toMatchObject({
      refusedForGood: { records: 1, codes: ['INVALID_OPERATION'], ids: ['0D5000000000001AAA'] },
      refusedToStay: 1,
      refusedIds: ['0D5000000000001AAA', '0D5000000000002AAA'],
    });

    const draft = refusal('INSUFFICIENT_ACCESS_OR_READONLY', 'only be updated in the draft state');
    noteRefused(of, '0D5000000000003AAA', [draft]);
    noteRefused(of, undefined, [draft]);
    expect(of.refusedForGood).toEqual({
      records: 3,
      codes: ['INVALID_OPERATION', 'INSUFFICIENT_ACCESS_OR_READONLY'],
      ids: ['0D5000000000001AAA', '0D5000000000003AAA'],
    });
  });

  it('are told apart where a text of theirs was written, the first of them by their Ids', () => {
    const of = tally();
    noteTextsAlone(of, []);
    expect(of.textsAlone).toBeUndefined();
    noteTextsAlone(of, ['003000000000001AAA']);
    noteTextsAlone(of, ['003000000000002AAA', '003000000000003AAA']);
    expect(of.textsAlone).toEqual({
      records: 3,
      ids: ['003000000000001AAA', '003000000000002AAA', '003000000000003AAA'],
    });
  });

  it('are not those that may be masked, their answer lost: they are counted and named apart', () => {
    const of = tally();
    noteRefused(of, '003000000000001AAA', [refusal('CHANGED_SINCE_SENT')]);
    expect(of.mayBeMasked).toBeUndefined();
    expect(of).toMatchObject({
      changedMeanwhile: 1,
      changedMeanwhileIds: ['003000000000001AAA'],
    });
    noteRefused(of, '003000000000002AAA', [refusal('MAY_BE_WRITTEN_THEN_CHANGED')]);

    expect(of).toMatchObject({ mayBeMasked: 1, mayBeMaskedIds: ['003000000000002AAA'] });
    expect(of.changedMeanwhile).toBe(1);
    expect(of.refusedIds).toEqual(['003000000000001AAA', '003000000000002AAA']);
    expect(refusedToStay([of])).toBe(0);
  });

  it('are kept with where the run stopped, those of the run before it where it reached none', () => {
    const progress = { objectApiName: 'Contact', done: true, refused: ['003000000000001AAA'] };
    const refused = { ...tally(), refused: 1 };

    expect(withRefusedToStay([{ tally: { ...refused, refusedToStay: 1 }, progress }])).toEqual([
      { ...progress, refusedToStay: 1 },
    ]);
    // A resume that reached them and was refused for the moment alone, or not at all.
    const before = { ...progress, refusedToStay: 1 };
    expect(withRefusedToStay([{ tally: refused, progress: before }])).toEqual([progress]);
    expect(withRefusedToStay([{ tally: tally(), progress: { ...before, refused: [] } }])).toEqual([
      { ...progress, refused: [] },
    ]);
    // One stopped before it reached them.
    expect(withRefusedToStay([{ tally: tally(), progress: before }])).toEqual([before]);
  });
});
