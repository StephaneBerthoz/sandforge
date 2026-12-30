import { describe, expect, it } from 'vitest';

import { RUN_CANCELLED } from '../forge/forgeAudit.js';
import {
  leftByObject,
  maskedNow,
  maskedWords,
  maskingAuditCounts,
  maskingAuditOutcome,
  maskingResultObjects,
  maskingStatus,
  maskingTotals,
  ranSentence,
  rowsToResume,
  stillToMask,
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

/** What `keep` records keep in each of these fields, where the org took no other value. */
const keeps = (keep: number, ...fields: string[]): NonNullable<MaskingTally['values']> => ({
  fields: (fields.length > 0 ? fields : ['Email']).map((field) => ({
    field,
    method: 'fake',
    by: 'rule',
    madeUp: 0,
    emptied: 0,
    kept: keep,
    methods: [],
  })),
  keep,
  keepIds: [],
});

describe('the tally of a masking run', () => {
  it('says which of the rows it left hold a text it redacted, and is no failure for it', () => {
    const half = tallyOf('Contact', {
      total: 2,
      refused: 2,
      textsAlone: { records: 1, ids: ['003000000000001AAA'] },
    });

    expect(maskingStatus([half], false)).toBe('partial');
    expect(maskingStatus([tallyOf('Contact', { total: 2, refused: 2 })], false)).toBe('failure');
    expect(ranSentence([half], { status: 'partial' })).toBe(
      'Anonymization partial: 0 masked, 2 rejected by the org — those records still hold their ' +
        'original values, but for the texts of 1 of them, redacted already.',
    );
    expect(maskingResultObjects([half])[0]).toMatchObject({
      notMasked: 2,
      textsAlone: { records: 1, ids: ['003000000000001AAA'] },
    });
  });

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
      recordsNothingToMask: 1,
    });
    expect(leftByObject([stopped, tallyOf('Lead', { total: 1, masked: 1 })])).toBe('Contact 6');
    expect(maskingResultObjects([stopped])).toEqual([
      {
        objectApiName: 'Contact',
        total: 10,
        processed: 4,
        failed: 2,
        notMasked: 6,
        nothingToMask: 1,
      },
    ]);
    // Those a resume read back held their mask, which is not nothing.
    expect(
      maskingResultObjects([
        tallyOf('Case', {
          total: 5,
          masked: 1,
          nothingToMask: 4,
          readBack: 3,
          alreadyMasked: 3,
        }),
      ]),
    ).toMatchObject([{ processed: 5, alreadyMasked: 3, nothingToMask: 1 }]);
    // Said only when there is one.
    expect(maskingResultObjects([tallyOf('Lead', { total: 1, masked: 1 })])).toEqual([
      { objectApiName: 'Lead', total: 1, processed: 1, failed: 0, notMasked: 0 },
    ]);
  });

  it('counts the rows it masked apart from those that held nothing to mask', () => {
    const contact = tallyOf('Contact', { total: 201, masked: 200, nothingToMask: 1 });
    expect(maskedNow([contact, tallyOf('Lead', { total: 2, masked: 2 })])).toBe(202);
    expect(maskedWords([contact])).toBe('200 masked (1 more held nothing to mask)');
    expect(maskedWords([tallyOf('Contact', { total: 2, masked: 2 })])).toBe('2 masked');

    // Those a resume read back holding what a call had sent held something: they are not among them.
    const resumed = tallyOf('Contact', {
      total: 201,
      nothingToMask: 201,
      readBack: 200,
      alreadyMasked: 200,
    });
    expect(maskedWords([resumed])).toBe('0 masked (1 more held nothing to mask)');
    expect(maskingTotals([resumed])).toMatchObject({ recordsNothingToMask: 1 });
  });

  it('says of no copy of an event that it held nothing to mask: Salesforce writes it with the event', () => {
    const copiesLeft = { records: 1, ids: ['00U000000000011AAA'], unread: 0, before: 0 };
    const event = tallyOf('Event', { total: 5, masked: 1, nothingToMask: 4, copies: 3 });

    expect(maskingTotals([event])).toMatchObject({ recordsProcessed: 5, recordsNothingToMask: 1 });
    expect(maskedWords([event])).toBe('1 masked (1 more held nothing to mask)');
    // One of them kept its value: it is among those not masked, and taken off once.
    expect(maskingTotals([{ ...event, copiesLeft }])).toMatchObject({
      recordsProcessed: 4,
      recordsNotMasked: 1,
      recordsNothingToMask: 1,
    });
    const alone = { ...event, total: 4, nothingToMask: 3 };
    expect(maskingTotals([alone])).not.toHaveProperty('recordsNothingToMask');
    expect(ranSentence([alone], { status: 'success' })).toBe(
      'Anonymization completed: 4 records processed.',
    );
    // By object, they are done with and were not written: counted so, beside how many they are.
    expect(maskingResultObjects([alone])).toMatchObject([
      { processed: 4, nothingToMask: 3, copies: 3 },
    ]);
  });

  it('says how many held nothing to mask in the sentence a run ends with, however it ended', () => {
    const lead = tallyOf('Lead', {
      total: 831,
      masked: 200,
      nothingToMask: 1,
      unanswered: 200,
      done: false,
    });
    const limit = { apiUsage: 14_250, apiLimit: 15_000, usagePercent: 95 };
    const left = '630 still hold their original values (Lead 630)';

    expect(ranSentence([lead], { status: 'partial', cancelled: true })).toBe(
      `Anonymization cancelled: 200 masked (1 more held nothing to mask) before the cancel — ${left}.`,
    );
    expect(ranSentence([lead], { status: 'partial', limit, resumable: true })).toBe(
      "Anonymization stopped at 95% of the org's daily API requests (14250 of 15000): 200 masked " +
        `(1 more held nothing to mask) — ${left}. Resume it once the org has requests to spare.`,
    );
    expect(ranSentence([lead], { status: 'partial', limit })).toContain(
      'Run it again once the org has requests to spare.',
    );
    const contact = tallyOf('Contact', { total: 4, masked: 3, nothingToMask: 1 });
    expect(ranSentence([contact], { status: 'success' })).toBe(
      'Anonymization completed: 4 records processed, 1 of them with nothing to mask.',
    );
    const values = keeps(1);
    expect(ranSentence([{ ...contact, values }], { status: 'partial' })).toBe(
      'Anonymization partial: 3 records processed, 1 of them with nothing to mask, and 1 masked ' +
        'in part (Contact: Email kept).',
    );
    expect(maskedWords([{ ...contact, values }])).toBe(
      '2 masked and 1 masked in part (Contact: Email kept), and 1 more held nothing to mask',
    );
  });

  it('says apart the rows of its snapshot that had left the filter, so that its counts come to the rows counted', () => {
    const [contact, lead] = maskingResultObjects([
      tallyOf('Contact', { total: 5, masked: 2, nothingToMask: 1, refused: 1, leftSince: 1 }),
      tallyOf('Lead', { total: 2, masked: 2 }),
    ]);

    expect(contact).toMatchObject({ leftSince: 1 });
    const { total = 0, processed = 0, notMasked = 0, leftSince = 0 } = contact ?? {};
    expect(processed + notMasked + leftSince).toBe(total);
    expect(lead).not.toHaveProperty('leftSince');
  });

  it('counts as not masked, and not as rows a resume masks, those masked in part', () => {
    const passport = {
      field: 'Passport__c',
      method: 'mask' as const,
      by: 'rule' as const,
      madeUp: 0,
      emptied: 0,
      kept: 1,
      methods: [],
    };
    const but = tallyOf('Contact', {
      total: 3,
      masked: 3,
      values: { fields: [passport], keep: 1, keepIds: ['003000000000001AAA'] },
    });

    expect(maskingTotals([but])).toEqual({
      recordsProcessed: 2,
      recordsFailed: 0,
      recordsNotMasked: 1,
    });
    expect(rowsToResume([but])).toBe(0);
    expect(maskingStatus([but], false)).toBe('partial');
    expect(maskingResultObjects([but])).toEqual([
      {
        objectApiName: 'Contact',
        total: 3,
        processed: 2,
        failed: 0,
        notMasked: 1,
        values: [passport],
        keepAValue: 1,
        keepAValueIds: ['003000000000001AAA'],
      },
    ]);
    // Written, so updated: the trail says what the org took.
    expect(maskingAuditCounts([but])).toMatchObject([{ updated: 3, failed: 0 }]);
  });

  describe('a run every record of which it masked in part, or had refused', () => {
    /** Three records: two that keep a value, one the org refused. */
    const written = tallyOf('Contact', {
      total: 3,
      masked: 2,
      refused: 1,
      values: keeps(2),
    });

    it('is partial, for it rewrote two of them, and says how many', () => {
      expect(maskingStatus([written], false)).toBe('partial');
      expect(ranSentence([written], { status: 'partial' })).toBe(
        'Anonymization partial: 2 masked in part (Contact: Email kept), 1 rejected by the org ' +
          '— those rejected still hold their original values.',
      );
    });

    it('is a failure when the org took none of them', () => {
      expect(maskingStatus([tallyOf('Contact', { total: 3, refused: 3 })], false)).toBe('failure');
    });

    it('is recorded as cancelled, once it wrote, when the user stopped it', () => {
      const stopped = { ...written, refused: 0, done: false };
      expect(maskingAuditOutcome([stopped], 'partial', true)).toEqual({ outcome: 'cancelled' });
      expect(ranSentence([stopped], { status: 'partial', cancelled: true })).toBe(
        'Anonymization cancelled: 2 masked in part (Contact: Email kept) before the cancel — 1 ' +
          'still hold their original values (Contact 1).',
      );
    });
  });

  it('says that a run whose every record keeps some fields masked them in part, and never that it processed none', () => {
    const values = keeps(8, 'Description', 'LastName', 'Email');
    const leads = tallyOf('Lead', { total: 8, masked: 8, values });
    expect(ranSentence([leads], { status: 'partial' })).toBe(
      'Anonymization partial: 8 records masked in part (Lead: Description, Email and LastName kept).',
    );
    expect(leftByObject([leads])).toBe('');
  });

  it('says apart what a run masked whole and what it masked in part, whatever ended it', () => {
    const values = keeps(1);
    const ended = tallyOf('Contact', { total: 3, masked: 3, values });
    const limit = { apiUsage: 960, apiLimit: 1_000, usagePercent: 96 };

    expect(ranSentence([ended], { status: 'partial' })).toBe(
      'Anonymization partial: 2 records processed and 1 masked in part (Contact: Email kept).',
    );
    expect(
      ranSentence([{ ...ended, total: 9, done: false }], {
        status: 'partial',
        limit,
        resumable: true,
      }),
    ).toBe(
      "Anonymization stopped at 96% of the org's daily API requests (960 of 1000): 2 masked and " +
        '1 masked in part (Contact: Email kept) — 6 still hold their original values (Contact ' +
        '6). Resume it once the org has requests to spare.',
    );
    // As it was, of a run that left no value in a record it wrote.
    const plain = tallyOf('Contact', { total: 3, masked: 2, refused: 1 });
    expect(ranSentence([plain], { status: 'partial' })).toBe(
      'Anonymization partial: 2 masked, 1 rejected by the org — those records still hold their ' +
        'original values.',
    );
    expect(ranSentence([tallyOf('Contact', { total: 3, masked: 3 })], { status: 'success' })).toBe(
      'Anonymization completed: 3 records processed.',
    );
  });

  describe('of a record that may be masked, changed in the org after the answer to its update was lost', () => {
    const C1 = '003000000000001AAA';
    const unsure = tallyOf('Contact', {
      total: 4,
      masked: 2,
      refused: 2,
      mayBeMasked: 1,
      mayBeMaskedIds: [C1],
    });
    const MAY_BE =
      ` 1 may be masked or not (Contact ${C1}): the answer to their update was lost, and they were ` +
      'changed in the org before it could go again. What was typed then is in clear until a ' +
      'resume masks it. Where the run kept the values first, a restore gives theirs back too.';

    it('never says that it holds its original values', () => {
      expect(ranSentence([unsure], { status: 'partial', resumable: true })).toBe(
        'Anonymization partial: 2 masked, 1 rejected by the org — those records still hold their ' +
          `original values.${MAY_BE}`,
      );
      const alone = { ...unsure, total: 3, refused: 1 };
      expect(ranSentence([alone], { status: 'partial', resumable: true })).toBe(
        `Anonymization partial: 2 masked.${MAY_BE}`,
      );
      expect(ranSentence([alone], { status: 'partial', cancelled: true, resumable: true })).toBe(
        'Anonymization cancelled: 2 masked before the cancel — every other record it had ' +
          `counted.${MAY_BE}`,
      );
      expect(
        ranSentence([{ ...unsure, total: 9, done: false }], { status: 'partial', cancelled: true }),
      ).toContain('— 6 still hold their original values (Contact 6). 1 may be masked or not');
    });

    it('is named in the result, left to resume, and may have been written in the audit trail', () => {
      expect(maskingResultObjects([unsure])).toMatchObject([
        { failed: 2, notMasked: 2, mayBeMasked: 1, mayBeMaskedIds: [C1] },
      ]);
      expect(rowsToResume([unsure])).toBe(2);
      expect(maskingAuditCounts([unsure])).toMatchObject([
        { updated: 2, failed: 2, mayHaveBeenWritten: 1 },
      ]);
    });
  });

  describe('of a record someone changed while its update waited to go again', () => {
    const C1 = '003000000000001AAA';
    const changed = tallyOf('Contact', {
      total: 4,
      masked: 2,
      refused: 2,
      changedMeanwhile: 1,
      changedMeanwhileIds: [C1],
    });
    const LEFT =
      ` 1 left as someone changed it while its update waited to go again (Contact ${C1}): the org ` +
      'refused nothing of it, and a resume masks what was typed then.';

    it('never says that the org rejected it, nor that it holds its original values', () => {
      expect(ranSentence([changed], { status: 'partial', resumable: true })).toBe(
        'Anonymization partial: 2 masked, 1 rejected by the org — those records still hold their ' +
          `original values.${LEFT}`,
      );
      const alone = { ...changed, total: 3, refused: 1 };
      expect(ranSentence([alone], { status: 'partial', resumable: true })).toBe(
        `Anonymization partial: 2 masked.${LEFT}`,
      );
      expect(
        ranSentence([{ ...changed, total: 9, done: false }], {
          status: 'partial',
          cancelled: true,
          resumable: true,
        }),
      ).toContain(`— 6 still hold their original values (Contact 6).${LEFT}`);
    });

    it('is counted apart in the result, among the rows it failed on as before, and left to resume', () => {
      expect(maskingTotals([changed])).toMatchObject({
        recordsFailed: 2,
        recordsNotMasked: 2,
        recordsChangedMeanwhile: 1,
      });
      expect(maskingTotals([tallyOf('Contact', { refused: 1 })])).not.toHaveProperty(
        'recordsChangedMeanwhile',
      );
      expect(maskingResultObjects([changed])).toMatchObject([
        { failed: 2, notMasked: 2, changedMeanwhile: 1, changedMeanwhileIds: [C1] },
      ]);
      expect(rowsToResume([changed])).toBe(2);
    });
  });

  it('counts, of a resume, the records the runs before it left with a value, and none of them twice', () => {
    const resumed = tallyOf('Contact', {
      total: 402,
      masked: 200,
      // Two hundred of a call read back, one of which went without its field.
      nothingToMask: 200,
      readBack: 200,
      alreadyMasked: 200,
      refused: 2,
      values: { fields: [], keep: 3, keepIds: [], keepBefore: 1, keepReadBack: 1 },
    });

    expect(maskingTotals([resumed])).toEqual({
      recordsProcessed: 398,
      recordsFailed: 2,
      recordsNotMasked: 5,
    });
    // One of the two hundred it wrote keeps a value, and none of the others is its own.
    expect(maskedWords([resumed])).toBe('199 masked and 1 masked in part');
    expect(stillToMask([resumed])).toBe(2);
    expect(rowsToResume([resumed])).toBe(2);
  });

  it('names the rows the org refused, and how many of them a resume would have refused again', () => {
    const [contact] = maskingResultObjects([
      tallyOf('Contact', {
        total: 3,
        masked: 1,
        refused: 2,
        refusedIds: ['003000000000001AAA', '003000000000002AAA'],
        refusedToStay: 1,
      }),
    ]);

    expect(contact).toMatchObject({
      failed: 2,
      failedIds: ['003000000000001AAA', '003000000000002AAA'],
      failedToStay: 1,
    });
  });

  it('is a success only when no row was left, a failure when none was done', () => {
    expect(maskingStatus([tallyOf('Contact', { total: 2, masked: 2 })], false)).toBe('success');
    expect(maskingStatus([tallyOf('Contact', { total: 2, masked: 1, refused: 1 })], false)).toBe(
      'partial',
    );
    expect(maskingStatus([tallyOf('Contact', { total: 2, refused: 2 })], false)).toBe('failure');
  });

  it('ends partial with every row masked when what it left could not be kept with its snapshot', () => {
    const all = tallyOf('Contact', { total: 2, masked: 2 });
    expect(maskingStatus([all], false, true)).toBe('partial');
    // It takes nothing from a run the org refused whole.
    const refused = tallyOf('Contact', { total: 2, refused: 2 });
    expect(maskingStatus([refused], false, true)).toBe('failure');
  });

  it('counts as left, and never sent, the records that came once their object was counted empty', () => {
    const contact = tallyOf('Contact', { total: 2, masked: 2 });
    const lead = tallyOf('Lead', { late: 3 });

    expect(maskingStatus([contact, lead], false)).toBe('partial');
    expect(rowsToResume([contact, lead])).toBe(3);
    expect(maskingAuditCounts([contact, lead])[1]).toMatchObject({
      objectApiName: 'Lead',
      updated: 0,
      notSent: 3,
    });
    // A run that counted none anywhere did not fail for them: nothing was refused.
    expect(maskingStatus([lead], false)).toBe('partial');
  });

  it('is recorded as stopped when a cancel came before any row, and cancelled after', () => {
    const none = [tallyOf('Contact', { total: 2, done: false })];
    const some = [tallyOf('Contact', { total: 2, masked: 1, done: false })];

    expect(maskingAuditOutcome(none, 'partial', true)).toEqual({
      outcome: 'stopped',
      code: RUN_CANCELLED,
    });
    expect(maskingAuditOutcome(some, 'partial', true)).toEqual({ outcome: 'cancelled' });
    // A resume with field history alone to delete, which deleted some: it changed the org.
    expect(maskingAuditOutcome([tallyOf('Contact')], 'partial', true, true)).toEqual({
      outcome: 'cancelled',
    });
    expect(maskingAuditCounts(some)).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', updated: 1, failed: 0, notSent: 1 }),
    ]);
  });

  it('says of a run stopped with no record to mask that it had none, not that it masked none of them', () => {
    const none = [tallyOf('Contact'), tallyOf('Lead')];
    expect(ranSentence(none, { status: 'partial', cancelled: true })).toBe(
      'Anonymization cancelled: it had no record left to mask.',
    );
    const limit = { apiUsage: 960, apiLimit: 1_000, usagePercent: 96 };
    expect(ranSentence(none, { status: 'partial', limit, resumable: true })).toBe(
      "Anonymization stopped at 96% of the org's daily API requests (960 of 1000): it had no " +
        'record left to mask. Resume it once the org has requests to spare.',
    );
  });

  it('counts as not masked, and not as rows a resume masks, those left for want of a copy', () => {
    const ids = ['003000000000003AAA'];
    const tally = tallyOf('Contact', {
      total: 2,
      masked: 2,
      notInSnapshot: 1,
      notInSnapshotIds: ids,
    });

    expect(maskingTotals([tally])).toMatchObject({ recordsNotMasked: 1, recordsNotInSnapshot: 1 });
    expect(rowsToResume([tally])).toBe(0);
    expect(maskingResultObjects([tally])[0]).toMatchObject({
      notMasked: 1,
      notInSnapshot: 1,
      notInSnapshotIds: ids,
    });
    expect(maskingAuditCounts([tally])[0]).toMatchObject({ updated: 2, notSent: 1 });
    // Nothing was refused: the run did what it holds to, and says what it left.
    const alone = tallyOf('Contact', { total: 1, notInSnapshot: 1, notInSnapshotRead: 1 });
    expect(maskingStatus([alone], false)).toBe('partial');
    // Left by the run a resume carries on: no row of the resume's own count, and said all the same.
    const before = tallyOf('Contact', { notInSnapshot: 1 });
    expect(maskingStatus([before], false)).toBe('partial');
    expect(maskingAuditCounts([before])).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', updated: 0, notSent: 1 }),
    ]);
  });

  it('counts as left, for a resume to mask, those created while a run that keeps no value went', () => {
    const ids = ['003000000000003AAA'];
    const tally = tallyOf('Contact', {
      total: 2,
      masked: 2,
      createdDuring: 1,
      createdDuringIds: ids,
    });

    expect(maskingStatus([tally], false)).toBe('partial');
    expect(maskingTotals([tally])).toEqual({
      recordsProcessed: 2,
      recordsFailed: 0,
      recordsNotMasked: 1,
    });
    expect(rowsToResume([tally])).toBe(1);
    expect(leftByObject([tally])).toBe('Contact 1');
    expect(maskingResultObjects([tally])[0]).toMatchObject({
      notMasked: 1,
      createdDuring: 1,
      createdDuringIds: ids,
    });
    expect(maskingAuditCounts([tally])[0]).toMatchObject({ updated: 2, notSent: 1 });
    // The org refused none: a run that had nothing else to mask did not fail.
    expect(maskingStatus([tallyOf('Contact', { createdDuring: 1 })], false)).toBe('partial');
  });

  it('counts them once in a resume, whose own count of the rows holds them', () => {
    const stopped = tallyOf('Contact', {
      total: 10,
      masked: 3,
      // Two it read, and one the run before it left, behind the rows it counted.
      notInSnapshot: 3,
      notInSnapshotRead: 2,
      done: false,
    });

    expect(maskingTotals([stopped]).recordsNotMasked).toBe(8);
    expect(rowsToResume([stopped])).toBe(5);
  });

  describe('of records no one may change', () => {
    // One draft masked; two emails counted apart, and sent to no one.
    const emails = tallyOf('EmailMessage', { total: 1, masked: 1, neverChanged: 2 });
    // Two posts the org was sent, and refused any change of; one it had no lock for.
    const notAllowed = { records: 2, codes: ['INVALID_OPERATION'], ids: ['a', 'b'] };
    const posts = tallyOf('FeedItem', { total: 3, refused: 3, refusedForGood: notAllowed });

    it('counts them as not masked, and gives no resume what the org would refuse for good', () => {
      expect(maskingTotals([emails, posts])).toEqual({
        recordsProcessed: 1,
        recordsFailed: 3,
        recordsNotMasked: 5,
      });
      expect(rowsToResume([emails])).toBe(0);
      expect(rowsToResume([posts])).toBe(1);
      expect(stillToMask([emails, posts])).toBe(1);
      expect(leftByObject([emails, posts])).toBe('EmailMessage 2, FeedItem 3');
      expect(maskingResultObjects([emails, posts])).toMatchObject([
        { total: 1, failed: 0, notMasked: 2, neverChanged: 2 },
        { total: 3, failed: 3, notMasked: 3, notAllowed },
      ]);
      // The others of their object may be changed: they are not among those no one may.
      expect(maskingResultObjects([posts])[0]).not.toHaveProperty('neverChanged');
      const email = tallyOf('EmailMessage', { total: 1, refused: 1, refusedForGood: notAllowed });
      expect(maskingResultObjects([email])[0]).toMatchObject({ neverChanged: 2 });
      expect(maskingResultObjects([email])[0]).not.toHaveProperty('notAllowed');
      expect(maskingResultObjects([tallyOf('Contact')])[0]).not.toHaveProperty('neverChanged');
    });

    it('ends partial when it masked the others, a failure when the org refused all it was sent', () => {
      expect(maskingStatus([emails], false)).toBe('partial');
      expect(maskingStatus([tallyOf('EmailMessage', { neverChanged: 2 })], false)).toBe('partial');
      const all = { total: 2, refused: 2, refusedForGood: notAllowed };
      expect(maskingStatus([tallyOf('FeedItem', all)], false)).toBe('failure');
    });

    it('records those it sent the org none of as not sent', () => {
      expect(maskingAuditCounts([emails, posts])).toMatchObject([
        { objectApiName: 'EmailMessage', updated: 1, failed: 0, notSent: 2 },
        { objectApiName: 'FeedItem', updated: 0, failed: 3 },
      ]);
      expect(maskingAuditCounts([posts])[0]).not.toMatchObject({ notSent: expect.any(Number) });
    });
  });
});
