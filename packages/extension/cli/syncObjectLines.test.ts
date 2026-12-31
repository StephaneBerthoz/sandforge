import { describe, it, expect } from 'vitest';
import type { SyncObjectResult } from '@sandforge/shared';
import { wentAlongWords } from '../src/modules/sync/goneAlong.js';
import { RUN_NOTES } from '../src/modules/sync/runNotes.js';
import {
  leftOutOfTheSync,
  leftToSetLines,
  lookupsLeftOutLines,
  objectCountsLine,
  objectErrorLines,
} from './syncObjectLines.js';

describe('objectErrorLines', () => {
  it('prints the first refusals, and every line on what it held back', () => {
    const refusal = 'REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c]';
    const held =
      'PARENT_REFUSED: 4 Contact records held back, not sent: the Account record their ' +
      'AccountId names was refused in this run, and written without it they would stand ' +
      'without their Account.';

    expect(objectErrorLines([refusal, refusal, refusal, refusal, refusal, held])).toEqual([
      refusal,
      refusal,
      refusal,
      held,
    ]);
    const lost = RUN_NOTES.notComingBack(2, 'Contact');
    expect(objectErrorLines([refusal, refusal, refusal, refusal, lost]).slice(3)).toEqual([lost]);
    const along = wentAlongWords(2, 'Account', [{ objectApiName: 'Task', records: 3 }]);
    expect(objectErrorLines([refusal, refusal, refusal, refusal, along]).slice(3)).toEqual([along]);
  });

  it('says once the way out of a key every person account leaves empty, however many they are', () => {
    const empty =
      'MATCH_KEY_EMPTY: Name is empty as the run writes it, so no Account record of the target ' +
      'can be found by its key (Name). Not written. Salesforce computes the Name of a person account.';
    const refusal = 'REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c]';

    // Refused row by row: a run printed the line for each row, or for the first three.
    expect(objectErrorLines(Array(180).fill(empty))).toEqual([empty]);
    expect(
      objectErrorLines([refusal, refusal, refusal, ...Array<string>(180).fill(empty)]),
    ).toEqual([refusal, refusal, refusal, empty]);
    // It takes the place of one line among the first, not of the refusals after it.
    const others = ['A: one', 'B: two', 'C: three'];
    expect(objectErrorLines([empty, empty, empty, ...others])).toEqual([empty, 'A: one', 'B: two']);
  });

  it('says once what to do about contacts of person accounts refused, not that a lookup is lost', () => {
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account';

    const lines = objectErrorLines([refusal, refusal, refusal, refusal]);

    expect(lines.slice(0, 3)).toEqual([refusal, refusal, refusal]);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toContain('what to do: the account it names is a person account there');
    // Another refusal under the same code is a lookup that found no record.
    const lost = 'INVALID_CROSS_REFERENCE_KEY: Owner ID: owner cannot be blank';
    expect(objectErrorLines([lost])).toEqual([lost]);
  });
});

describe('objectCountsLine', () => {
  it('counts what a stop kept from an object, which those sent leave out', () => {
    expect(
      objectCountsLine({
        objectApiName: 'Account',
        processed: 26,
        success: 26,
        failed: 0,
        skipped: 0,
        notSent: 9,
      }),
    ).toBe('Account: 26 processed, 26 succeeded, 0 failed, 0 skipped, 9 never sent');
  });

  it('counts the contact roles linked to the ones the platform wrote as linked, not skipped, as its line under it says', () => {
    // On a scratch org: "OpportunityContactRole: 0 processed, 0 succeeded, 0
    // failed, 1 skipped", over "1 record(s) linked to the contact role the
    // platform wrote with their opportunity".
    expect(
      objectCountsLine({
        objectApiName: 'OpportunityContactRole',
        processed: 0,
        success: 0,
        failed: 0,
        skipped: 1,
        writtenByThePlatform: { records: 1, given: 1 },
      }),
    ).toBe('OpportunityContactRole: 0 processed, 0 succeeded, 0 failed, 0 skipped, 1 linked');
    // What an earlier run copied stays skipped beside them.
    expect(
      objectCountsLine({
        objectApiName: 'OpportunityContactRole',
        processed: 2,
        success: 2,
        failed: 0,
        skipped: 3,
        writtenByThePlatform: { records: 2, given: 2 },
      }),
    ).toBe('OpportunityContactRole: 2 processed, 2 succeeded, 0 failed, 1 skipped, 2 linked');
    expect(
      objectCountsLine({
        objectApiName: 'Account',
        processed: 1,
        success: 1,
        failed: 0,
        skipped: 0,
      }),
    ).toBe('Account: 1 processed, 1 succeeded, 0 failed, 0 skipped');
  });

  it('counts the records linked to one the target holds as a duplicate as linked, not skipped, as its line under it says', () => {
    // The target refused the account "DUPLICATE_VALUE: duplicate value found:
    // Ext_Id__c duplicates value on record with id: <its id>", and the run
    // linked it: the line read "1 processed, 0 succeeded, 0 failed, 1
    // skipped" over "1 record(s) linked to a record the target holds".
    expect(
      objectCountsLine({
        objectApiName: 'Account',
        processed: 3,
        success: 2,
        failed: 0,
        skipped: 1,
        linkedToExisting: { records: 1, refusal: 'DUPLICATE_VALUE: duplicate value found' },
      }),
    ).toBe('Account: 3 processed, 2 succeeded, 0 failed, 0 skipped, 1 linked');
    // Beside the contact roles the platform wrote, and what an earlier run copied.
    expect(
      objectCountsLine({
        objectApiName: 'OpportunityContactRole',
        processed: 2,
        success: 1,
        failed: 0,
        skipped: 4,
        linkedToExisting: { records: 1 },
        writtenByThePlatform: { records: 2, given: 2 },
      }),
    ).toBe('OpportunityContactRole: 2 processed, 1 succeeded, 0 failed, 1 skipped, 3 linked');
    // And beside those linked to a record this run created.
    expect(
      objectCountsLine({
        objectApiName: 'Account',
        processed: 4,
        success: 1,
        failed: 0,
        skipped: 3,
        linkedToExisting: { records: 1 },
        linkedToCreated: { records: 2 },
      }),
    ).toBe('Account: 4 processed, 1 succeeded, 0 failed, 0 skipped, 3 linked');
  });
});

describe('leftOutOfTheSync', () => {
  it('gives, per object, how many the target refused and the lines of its summary, and no line of an object with no refusal', () => {
    const refusal = 'REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c]';
    const result = (objectApiName: string, errors: string[]): SyncObjectResult => ({
      objectApiName,
      operation: 'insert',
      processed: 5,
      success: 5 - errors.length,
      failed: errors.length,
      skipped: 0,
      conflictCount: 0,
      errors,
    });

    expect(
      leftOutOfTheSync([
        result('Account', []),
        result('Contact', [refusal, refusal, refusal, refusal]),
      ]),
    ).toEqual([
      { objectApiName: 'Account', count: 0, lines: [] },
      {
        objectApiName: 'Contact',
        count: 4,
        lines: [
          '  Contact: 5 processed, 1 succeeded, 4 failed, 0 skipped',
          `      ${refusal}`,
          `      ${refusal}`,
          `      ${refusal}`,
        ],
      },
    ]);
    const lost = RUN_NOTES.notComingBack(2, 'Contact');
    expect(leftOutOfTheSync([result('Contact', [refusal, lost])])[0]).toMatchObject({
      lines: expect.arrayContaining([`      ${lost}`]),
      lostForGood: true,
    });
  });

  it('says of the records a stop left unsent that running it again is enough, and no advice on their refusal', () => {
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';
    const stopped: SyncObjectResult = {
      objectApiName: 'Account',
      operation: 'upsert',
      processed: 6,
      success: 0,
      failed: 6,
      skipped: 0,
      conflictCount: 0,
      errors: [],
      notSentAgain: { records: 6, refusal, runAgain: 'sets' },
    };
    expect(leftOutOfTheSync([stopped])).toEqual([
      {
        objectApiName: 'Account',
        count: 6,
        lines: [
          '  Account: 6 processed, 0 succeeded, 0 failed, 0 skipped, 6 not sent again',
          `      6 record(s) not sent again: the target refused them as first sent (${refusal}), ` +
            'and the run was stopped before it sent them again without what was refused. Run it ' +
            'again: there is nothing to change first.',
        ],
      },
    ]);
  });
});

describe('the lookups a stop left unset', () => {
  const left = (runAgain?: 'sets' | 'setsOnceSettled' | 'copiesAgain') => ({
    records: 2,
    fields: ['Primary_Contact__c'],
    reason: 'notReached' as const,
    ...(runAgain ? { runAgain } : {}),
  });

  it('say what the same run made again does of them', () => {
    const why =
      '2 record(s) written without Primary_Contact__c: the run was stopped before it was set, ' +
      'once the record it names was written.';

    expect(lookupsLeftOutLines({ lookupsLeftOut: [left('sets')] })).toEqual([
      `${why} The same run made again sets it.`,
    ]);
    expect(lookupsLeftOutLines({ lookupsLeftOut: [left('setsOnceSettled')] })).toEqual([
      `${why} The same run made again sets it once the call no answer came for is settled: ` +
        'until then it is refused.',
    ]);
    expect(lookupsLeftOutLines({ lookupsLeftOut: [left('copiesAgain')] })).toEqual([
      `${why} The same run made again would copy these records a second time: delete this one ` +
        'first, or set it by hand.',
    ]);
    // A run kept before it was said.
    expect(lookupsLeftOutLines({ lookupsLeftOut: [left()] })).toEqual([why]);
  });

  it('are said after their object for a run an error ended, and nothing else it left out', () => {
    const object = (objectApiName: string, lookupsLeftOut: SyncObjectResult['lookupsLeftOut']) =>
      ({ objectApiName, lookupsLeftOut }) as unknown as SyncObjectResult;

    expect(
      leftToSetLines([
        object('Account', [
          left('sets'),
          { records: 1, fields: ['OwnerId'], reason: 'notInTarget' },
        ]),
        object('Contact', undefined),
      ]),
    ).toEqual([
      expect.stringMatching(/^Account: 2 record\(s\) written without Primary_Contact__c/),
    ]);
  });
});
