import { describe, expect, it } from 'vitest';
import { leftTheOrgAsItWas, readMaskingEnded, type MaskingEndedSaid } from './readMaskingEnded';

/** What a run that wrote everything it read says, with what `more` changes of it. */
const said = (more: Partial<MaskingEndedSaid>): MaskingEndedSaid => ({
  why: 'ended',
  processed: 0,
  notMasked: 0,
  inPart: [],
  nothingToMask: 0,
  refused: 0,
  wroteNothing: false,
  refusals: [],
  ...more,
});
const REFUSED = {
  objectApiName: 'Contact',
  records: 3,
  groups: [
    {
      code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      fields: ['Email'],
      count: 3,
      example: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Keep the email [Email]',
    },
  ],
};

describe('readMaskingEnded', () => {
  it('reads the counts of an answer, and none of one that counts nothing', () => {
    expect(readMaskingEnded({ recordsProcessed: 4, recordsNotMasked: 1 })).toEqual(
      said({ processed: 4, notMasked: 1 }),
    );
    expect(readMaskingEnded({ recordsProcessed: 4, recordsNothingToMask: 3 })).toEqual(
      said({ processed: 4, nothingToMask: 3 }),
    );
    expect(readMaskingEnded({ recordsProcessed: 4, covered: [{ objects: ['Contact'] }] })).toEqual(
      said({ processed: 4, covered: ['Contact'] }),
    );
    const tied = [{ objectApiName: 'Task', records: 2 }];
    for (const valuesKeptIn of ['bk-1', null]) {
      expect(readMaskingEnded({ recordsProcessed: 4, tied, valuesKeptIn })).toEqual(
        said({ processed: 4, tied, kept: valuesKeptIn !== null }),
      );
      // Nothing was masked: the people have the names they had.
      expect(
        readMaskingEnded({ recordsProcessed: 0, tied, valuesKeptIn, wroteNothing: true }),
      ).toEqual(said({ tied, wroteNothing: true }));
    }
    expect(readMaskingEnded({ status: 'partial' })).toBeNull();
    expect(readMaskingEnded(null)).toBeNull();
  });

  it('reads who stopped it before its end, its user or the requests the org has left', () => {
    const whyOf = (answer: Record<string, unknown>) =>
      readMaskingEnded({ recordsProcessed: 4, recordsNotMasked: 2, ...answer })?.why;
    expect(whyOf({ cancelled: true })).toBe('cancelled');
    expect(whyOf({ stoppedAtApiLimit: true, cancelled: false })).toBe('apiLimit');
    expect(whyOf({ cancelled: false })).toBe('ended');
  });

  it('reads the records masked in part, with the fields they keep', () => {
    const inPart = [
      { objectApiName: 'Lead', records: 8, fields: [{ field: 'Email', records: 8 }] },
    ];
    expect(
      readMaskingEnded({ recordsProcessed: 0, recordsNotMasked: 8, maskedInPart: inPart }),
    ).toEqual(said({ notMasked: 8, inPart }));
  });

  it('reads what the org refused and why, and leaves its count to the slices of a run in slices', () => {
    const answer = {
      recordsProcessed: 0,
      recordsNotMasked: 3,
      recordsFailed: 3,
      wroteNothing: true,
      refusals: [REFUSED],
    };
    const read = said({ notMasked: 3, refused: 3, wroteNothing: true, refusals: [REFUSED] });
    expect(readMaskingEnded(answer)).toEqual(read);
    expect(readMaskingEnded({ ...answer, slices: {} })).toEqual({ ...read, refused: 0 });
    // Of those counted as failed, the org refused none someone changed meanwhile.
    expect(readMaskingEnded({ ...answer, recordsChangedMeanwhile: 1 })).toEqual({
      ...read,
      refused: 2,
      changedMeanwhile: 1,
    });
  });
});

describe('leftTheOrgAsItWas', () => {
  it('holds of a run that wrote nothing and left records, not of one that found nothing to mask', () => {
    expect(leftTheOrgAsItWas(said({ wroteNothing: true, notMasked: 3 }))).toBe(true);
    expect(leftTheOrgAsItWas(said({ wroteNothing: true, processed: 4, nothingToMask: 4 }))).toBe(
      false,
    );
    expect(leftTheOrgAsItWas(said({ processed: 1, notMasked: 3 }))).toBe(false);
    expect(leftTheOrgAsItWas(null)).toBe(false);
  });
});
