import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { linksLeftEmptyNotes, type CloneReports } from './linksLeftEmpty.js';

/*
 * The links a clone wrote its records without, read back from its reports to
 * the object, the field and how many. A clone run whole on the memory org is
 * read in `sandforge-env.forge.test.ts`.
 */

/** The start of each message the executor writes on a report without a failure. */
const OUTSIDE =
  'Written without AccountId: the target holds no record of these ids, outside the run.';
const HELD_BACK =
  'Written without AccountId: the record it names is one the run holds back or leaves aside, never written.';
const EMPTY = 'Written with the lookup empty: the Account record it points at is not in the clone.';
const ASIDE =
  'Left aside, not written: AccountId may not be left empty, and names a Account record the source does not hold';
const OWNER =
  'Written with the user the run writes as for owner: the target holds these owners inactive (005000000000001AAA) and that user may not give a record an inactive owner.';

const report = (
  message: string,
  recordSummary = 'AccountId → Account (2 records)',
  over: Partial<CloneReports[number]> = {},
): CloneReports[number] => ({
  objectApiName: 'Contact',
  failedCount: 0,
  samples: [{ recordSummary, messages: [message] }],
  ...over,
});

describe('the links a clone wrote its records without', () => {
  it('names each by object, field and rows, with where the record it names is', () => {
    expect(
      [OUTSIDE, HELD_BACK, EMPTY].flatMap((message) =>
        linksLeftEmptyNotes([report(message)], false),
      ),
    ).toEqual([
      'Contact: written without AccountId on 2 rows: the Account it names is not in the clone, nor in the org to fill',
      'Contact: written without AccountId on 2 rows: the Account it names is one the clone holds back or leaves aside',
      'Contact: written without AccountId on 2 rows: the Account it names is not in the clone',
    ]);
  });

  it('says them of a dry run as what a run would do', () => {
    expect(linksLeftEmptyNotes([report(EMPTY), report(ASIDE), report(OWNER)], true)).toEqual([
      'Contact: would be written without AccountId on 2 rows: the Account it names is not in the clone',
      'Contact: 2 rows would be left aside, not written: AccountId may not be left empty, and the Account it names is not in the clone',
      'Contact: 2 rows would be written with the user the clone writes as for owner: the org to fill holds their owners inactive',
    ]);
  });

  it('names no record: an owner’s Id stays in the clone’s answer', () => {
    const notes = linksLeftEmptyNotes([report(OWNER, 'OwnerId → User (1 record)')], false);

    expect(notes).toEqual([
      'Contact: 1 row written with the user the clone writes as for owner: the org to fill holds their owners inactive',
    ]);
  });

  it('counts a link said more than once together, and one whose object is not told as a record', () => {
    const again = report(EMPTY, 'AccountId → Account (3 records)');
    const untold = report(EMPTY, 'ReportsToId (1 record)');

    expect(linksLeftEmptyNotes([report(EMPTY), again, untold], false)).toEqual([
      'Contact: written without AccountId on 5 rows: the Account it names is not in the clone',
      'Contact: written without ReportsToId on 1 row: the record it names is not in the clone',
    ]);
  });

  it('leaves aside a failure, a report of another kind, and one it cannot read', () => {
    expect(
      linksLeftEmptyNotes(
        [
          report(EMPTY, undefined, { failedCount: 2 }),
          report('2 tasks are written by the platform itself.'),
          report(EMPTY, 'Name=Acme, Phone=…'),
          report(EMPTY, undefined, { objectApiName: '__run__ ' }),
          { objectApiName: 'Contact', failedCount: 0 },
          { objectApiName: 'Contact', failedCount: 0, samples: ['text'] },
        ],
        false,
      ),
    ).toEqual([]);
    expect(linksLeftEmptyNotes(undefined, false)).toEqual([]);
  });

  it('reads the words the executor writes them in', () => {
    const executor = readFileSync(
      join(__dirname, '../../src/modules/forge/ForgeExecutor.ts'),
      'utf8',
    ).replace(/['`] \+\n\s*['`]/g, '');

    for (const words of [
      'Written without ${field}: the target holds no record of these ids, outside the run.',
      'Written without ${field}: the record it names is one the run holds back or leaves aside, never written.',
      'Written with the lookup empty: the ',
      'Left aside, not written: ${',
      'Written with the user the run writes as for owner: the target holds these owners inactive',
    ]) {
      expect(executor).toContain(words);
    }
  });
});
