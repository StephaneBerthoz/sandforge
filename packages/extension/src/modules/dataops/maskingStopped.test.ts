import { describe, expect, it } from 'vitest';
import type { DataOpsAnonymizeResponse, MaskedValueInstead } from '@sandforge/shared';

import type { MaskingCheckpoint } from './MaskingCheckpointStore.js';
import {
  maskingEndedShortOf,
  maskingResultCounts,
  maskingStoppedOf,
  maskingStoppedSentence,
  recordsLeftWords,
  whyNoneWritten,
  whyRecordsLeft,
} from './maskingStopped.js';
import type { MaskingTally } from './maskingTally.js';

const LEADS: MaskingTally = {
  objectApiName: 'Lead',
  total: 831,
  masked: 200,
  nothingToMask: 1,
  refused: 0,
  unanswered: 200,
  done: false,
};
const DONE: MaskingTally = {
  ...LEADS,
  objectApiName: 'Contact',
  total: 3,
  masked: 3,
  nothingToMask: 0,
  unanswered: 0,
  done: true,
};

/** A field the org took no other value in, of `kept` records. */
const keptIn = (field: string, kept: number): MaskedValueInstead => ({
  field,
  method: 'fake',
  by: 'rule',
  madeUp: 0,
  emptied: 0,
  kept,
  methods: [],
});

/** Nine records: two masked whole, one masked in part, two refused, four not reached. */
const KEPT: MaskingTally = {
  ...LEADS,
  objectApiName: 'Contact',
  total: 9,
  masked: 3,
  nothingToMask: 0,
  refused: 2,
  unanswered: 0,
  values: { fields: [keptIn('Email', 1)], keep: 1, keepIds: ['003000000000001AAA'] },
};

const STOPPED_AT: MaskingCheckpoint = {
  id: 'run-1',
  orgId: 'org-1',
  templateId: 'tpl-1',
  fingerprint: 'f'.repeat(64),
  savedAt: '2026-12-28T10:00:00.000Z',
  objects: [{ objectApiName: 'Lead', done: false, refused: [] }],
};

/** An error as the client throws it, its code beside its message. */
const refusedBy = (errorCode: string, message: string): Error =>
  Object.assign(new Error(message), { errorCode });

describe('maskingStoppedOf', () => {
  it('says why a masking stopped, what it did object by object, and what carries it on', () => {
    expect(
      maskingStoppedOf(
        refusedBy(
          'ERROR_HTTP_401',
          '[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]',
        ),
        [LEADS, DONE],
        { org: 'DevSandbox', stoppedAt: STOPPED_AT },
      ),
    ).toEqual({
      cause: 'session',
      org: 'DevSandbox',
      masked: 203,
      nothingToMask: 1,
      left: [{ objectApiName: 'Lead', records: 630 }],
      mayBeMasked: 200,
      resume: { id: 'run-1', savedAt: '2026-12-28T10:00:00.000Z' },
    });
  });

  it('says of the run Resume carries on that it masks in slices, or that its place was made again', () => {
    const resumeOf = (more: Partial<MaskingCheckpoint>) =>
      maskingStoppedOf(new Error('socket hang up'), [LEADS], {
        org: 'DevSandbox',
        stoppedAt: { ...STOPPED_AT, ...more },
      }).resume;
    const { id, savedAt } = STOPPED_AT;
    expect(resumeOf({ setId: 'set-1' })).toEqual({ id, savedAt, slices: true });
    expect(resumeOf({ rebuilt: true })).toEqual({ id, savedAt, rebuilt: true });
  });

  it('says of the records it left those a text of which it had redacted', () => {
    const half = { ...LEADS, textsAlone: { records: 200, ids: ['00Q000000000001AAA'] } };
    const stopped = maskingStoppedOf(new Error('socket hang up'), [half], { org: 'DevSandbox' });
    expect(stopped.textsAlone).toBe(200);
    expect(maskingStoppedSentence('socket hang up', [half])).toContain(
      '630 still hold their original values (Lead 630), but for the texts of 200 of them, ' +
        'redacted already',
    );
    expect(
      maskingStoppedOf(new Error('socket hang up'), [LEADS], { org: 'DevSandbox' }),
    ).not.toHaveProperty('textsAlone');
  });

  it('says with the resume the records the org would refuse again, and those it does not mask again', () => {
    const [lead] = STOPPED_AT.objects;
    const keepsAValue = { records: 3, fields: [] };
    const stoppedAt = {
      ...STOPPED_AT,
      objects: [
        { ...lead, refusedToStay: 2, keepsAValue },
        { ...lead, objectApiName: 'Contact' },
        {
          ...lead,
          objectApiName: 'Event',
          copies: { records: 2, ids: ['00U000000000001AAA', '00U000000000002AAA'] },
        },
      ],
    };
    const { resume } = maskingStoppedOf(new Error('socket hang up'), [LEADS], {
      org: 'DevSandbox',
      stoppedAt,
    });
    expect(resume).toEqual({
      id: STOPPED_AT.id,
      savedAt: STOPPED_AT.savedAt,
      objects: [
        { objectApiName: 'Lead', refusedToStay: 2, keepAValue: 3 },
        { objectApiName: 'Event', copiesLeft: 2 },
      ],
    });
  });

  it('says with the resume the records whose history and posts it has still to delete', () => {
    const { resume } = maskingStoppedOf(new Error('socket hang up'), [LEADS], {
      org: 'DevSandbox',
      stoppedAt: {
        ...STOPPED_AT,
        history: {
          purge: true,
          pending: [{ objectApiName: 'Lead', ids: ['00Q000000000001AAA', '00Q000000000002AAA'] }],
        },
      },
    });
    expect(resume?.objects).toEqual([{ objectApiName: 'Lead', historyOf: 2 }]);
  });

  it('says of those left the records masked in part, with the fields they keep', () => {
    expect(
      maskingStoppedOf(new Error('socket hang up'), [KEPT], { org: 'DevSandbox' }),
    ).toMatchObject({
      masked: 2,
      left: [{ objectApiName: 'Contact', records: 7 }],
      butForAField: 1,
      inPart: [{ objectApiName: 'Contact', records: 1, fields: [{ field: 'Email', records: 1 }] }],
    });
    const none = maskingStoppedOf(new Error('socket hang up'), [LEADS], { org: 'DevSandbox' });
    expect(none).not.toHaveProperty('butForAField');
    expect(none).not.toHaveProperty('inPart');
  });

  it('says that the org would not tell its duplicate items, and offers no resume of a run none was kept of', () => {
    const stopped = maskingStoppedOf(refusedBy('UNABLE_TO_LOCK_ROW', 'unable to obtain'), [LEADS], {
      org: 'DevSandbox',
      duplicatesUnread: true,
    });
    expect(stopped).toMatchObject({ cause: 'refused', duplicatesUnread: true });
    expect(stopped).not.toHaveProperty('resume');
  });
});

describe('maskingStoppedSentence', () => {
  it('counts for the command line the records masked apart from those that held nothing to mask', () => {
    expect(maskingStoppedSentence('INVALID_SESSION_ID: Session expired or invalid', [LEADS])).toBe(
      'INVALID_SESSION_ID: Session expired or invalid — 200 masked (1 more held nothing to mask) ' +
        'before it stopped; 630 still hold their original values (Lead 630). 200 of them may be ' +
        'masked all the same: the answer to their update was lost.',
    );
  });

  it('does not count among those that hold their values the records masked in part', () => {
    expect(maskingStoppedSentence('socket hang up', [KEPT])).toBe(
      'socket hang up — 2 masked and 1 masked in part (Contact: Email kept) before it stopped; ' +
        '6 still hold their original values (Contact 6).',
    );
    const every = { ...KEPT, total: 3, refused: 0 };
    expect(maskingStoppedSentence('socket hang up', [every])).toBe(
      'socket hang up — 2 masked and 1 masked in part (Contact: Email kept) before it stopped.',
    );
  });
});

describe('maskingEndedShortOf', () => {
  const RESULT: DataOpsAnonymizeResponse['payload'] = {
    templateId: 'tpl-1',
    status: 'partial',
    message: 'Anonymization partial.',
    recordsProcessed: 301,
    recordsFailed: 2,
    recordsNotMasked: 2,
    objects: [],
    errors: [{ objectApiName: 'Lead', message: 'Company is required' }],
  };

  /** A resume that read back a hundred records of a call whose answer was lost, and wrote two hundred. */
  const RESUMED: MaskingTally[] = [
    {
      ...LEADS,
      total: 303,
      masked: 200,
      nothingToMask: 101,
      readBack: 100,
      alreadyMasked: 100,
      refused: 2,
      unanswered: 0,
      done: true,
    },
    { ...DONE, total: 0, masked: 0 },
  ];

  it('counts what this run wrote: not the records with nothing to mask, nor those a resume found masked', () => {
    expect(maskingEndedShortOf(RESULT, RESUMED, 'DevSandbox')).toEqual({
      why: 'ended',
      org: 'DevSandbox',
      masked: 200,
      nothingToMask: 1,
      left: [{ objectApiName: 'Lead', records: 2 }],
      refusal: { objectApiName: 'Lead', said: 'Company is required' },
    });
  });

  it('says apart the refused records that may be masked, someone having changed them since', () => {
    const [lead] = RESUMED;
    expect(maskingEndedShortOf(RESULT, [{ ...lead, mayBeMasked: 1 }], 'DevSandbox')).toMatchObject({
      left: [{ objectApiName: 'Lead', records: 2 }],
      mayBeMasked: 1,
    });
  });

  it('says apart the records left as someone changed them, and quotes the org of one it refused', () => {
    const [lead] = RESUMED;
    const theirs = { objectApiName: 'Contact', message: 'CHANGED_SINCE_SENT: left as it is' };
    const ended = (errors: typeof RESULT.errors) =>
      maskingEndedShortOf({ ...RESULT, errors }, [{ ...lead, changedMeanwhile: 1 }], 'DevSandbox');

    expect(ended([theirs, ...RESULT.errors])).toMatchObject({
      left: [{ objectApiName: 'Lead', records: 2 }],
      changedMeanwhile: 1,
      refusal: { objectApiName: 'Lead', said: 'Company is required' },
    });
    expect(ended([theirs])).not.toHaveProperty('refusal');
  });

  it('says apart the records it masked in part, one of those it read back among them', () => {
    const [lead] = RESUMED;
    const fields = [keptIn('LastName', 1), keptIn('Email', 2), keptIn('Email', 1)];
    const values = { fields, keep: 3, keepIds: [], keepBefore: 1, keepReadBack: 1 };
    expect(maskingEndedShortOf(RESULT, [{ ...lead, values }], 'DevSandbox')).toMatchObject({
      masked: 199,
      nothingToMask: 1,
      left: [{ objectApiName: 'Lead', records: 5 }],
      butForAField: 3,
      inPart: [
        {
          objectApiName: 'Lead',
          records: 3,
          fields: [
            { field: 'Email', records: 3 },
            { field: 'LastName', records: 1 },
          ],
        },
      ],
    });
  });

  it('says a Stop, a limit reached, and what the duplicate rules wrote meanwhile', () => {
    const ended = (more: Partial<typeof RESULT>) =>
      maskingEndedShortOf({ ...RESULT, errors: [], ...more }, RESUMED, 'DevSandbox');
    expect(ended({ cancelled: true })).toMatchObject({ why: 'cancelled' });
    expect(ended({ stoppedAtApiLimit: true })).toMatchObject({ why: 'apiLimit' });
    expect(ended({ duplicates: { rules: [], sets: 2, items: 5 } })).toMatchObject({
      duplicateSets: 2,
    });
    expect(ended({ duplicates: { rules: [], sets: 0, items: 5 } })).toMatchObject({
      duplicateItems: 5,
    });
    expect(
      ended({ duplicates: { rules: [], sets: 0, items: 0, unread: 'timeout' } }),
    ).toMatchObject({
      duplicatesUnread: true,
    });
  });
});

describe('a masking that ended by itself', () => {
  const LIMIT = { apiUsage: 14_250, apiLimit: 15_000, usagePercent: 95 };
  const REFUSED: MaskingTally = { ...DONE, objectApiName: 'Contact', total: 5, refused: 2 };

  it('gives the log the reason records were left', () => {
    const why = (
      tallies: MaskingTally[],
      how: Partial<Parameters<typeof whyRecordsLeft>[1]> = {},
    ) => whyRecordsLeft(tallies, { status: 'partial', cancelled: false, ...how });
    expect(why([REFUSED], { cancelled: true })).toBe('cancelled');
    expect(why([REFUSED], { limit: LIMIT })).toBe("stopped at 95% of the org's API requests");
    expect(why([REFUSED])).toBe('refused by the org');
    // The org refused none of those someone changed as their update waited.
    expect(why([{ ...REFUSED, changedMeanwhile: REFUSED.refused }])).toBe(
      'changed as their update waited to go again',
    );
    expect(why([LEADS])).toBe('not reached');
    expect(why([{ ...DONE, total: 5, notInSnapshot: 2 }])).toBe('left without a copy');
    expect(why([{ ...DONE, total: 5, neverChanged: 2 }])).toBe(
      'left as Salesforce lets no one change them',
    );
    expect(why([{ ...KEPT, total: 3, refused: 0, done: true }])).toBe('masked in part');
    const copiesLeft = { records: 1, unread: 0, before: 0, ids: ['00U000000000002AAA'] };
    expect(why([{ ...DONE, total: 4, nothingToMask: 1, copies: 1, copiesLeft }])).toBe(
      'copies of events Salesforce did not write',
    );
  });

  it('gives the log the records left whole, and apart those masked in part', () => {
    expect(recordsLeftWords([LEADS])).toBe('630 record(s) not masked — Lead 630');
    expect(recordsLeftWords([KEPT])).toBe(
      '6 record(s) not masked — Contact 6; 1 masked in part (Contact: Email kept)',
    );
    expect(recordsLeftWords([{ ...KEPT, total: 3, refused: 0 }])).toBe(
      '1 masked in part (Contact: Email kept)',
    );
  });

  it('gives its result the records masked in part, with the fields they keep', () => {
    expect(maskingResultCounts([KEPT])).toMatchObject({
      recordsNotMasked: 7,
      maskedInPart: [
        { objectApiName: 'Contact', records: 1, fields: [{ field: 'Email', records: 1 }] },
      ],
    });
    expect(maskingResultCounts([DONE])).not.toHaveProperty('maskedInPart');
  });

  it('says that the org refused the records of a run that wrote none, but for those someone changed', () => {
    const none = { ...DONE, masked: 0, refused: 3 };
    expect(whyNoneWritten([none])).toBe('The org refused the 3 record(s)');
    expect(whyNoneWritten([{ ...none, changedMeanwhile: 1 }])).toBe(
      'The org refused the 2 record(s)',
    );
    expect(whyNoneWritten([{ ...none, changedMeanwhile: 3 }])).toBe(
      '3 record(s) changed as their update waited to go again, and left so',
    );
  });

  it('gives its result the counts of the run and of each object, with those a resume found masked', () => {
    expect(
      maskingResultCounts([{ ...DONE, nothingToMask: 2, total: 5, readBack: 2, alreadyMasked: 1 }]),
    ).toMatchObject({
      recordsProcessed: 5,
      recordsFailed: 0,
      recordsNotMasked: 0,
      recordsNothingToMask: 1,
      alreadyMasked: 1,
      objects: [{ objectApiName: 'Contact', processed: 5, nothingToMask: 1, alreadyMasked: 1 }],
    });
  });
});
