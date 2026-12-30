import { describe, it, expect } from 'vitest';
import { syncNoteKeys, syncNoteWords } from './sync-notes.js';

const NOTES = 'syncNotes';

describe('syncNoteWords', () => {
  it('gives the key of a note and what it holds, a count as a number', () => {
    expect(
      syncNoteWords(
        '3 record(s) carry no value in Ext_Id__c: an upsert matches on it, and the target ' +
          'refuses a record without one.',
      ),
    ).toEqual([{ key: `${NOTES}.emptyUpsertKey`, params: { count: 3, field: 'Ext_Id__c' } }]);
  });

  it('knows the notes of a calendar, one row or several', () => {
    const copies = (count: number, what: string): string =>
      `${count} ${what} left out: the platform makes one for each user invited in the target`;
    expect(syncNoteWords(copies(1, "copy in an invitee's calendar"))).toEqual([
      { key: `${NOTES}.eventCopies`, params: { count: 1 } },
    ]);
    expect(syncNoteWords(copies(2, "copies in invitees' calendars"))).toEqual([
      { key: `${NOTES}.eventCopies`, params: { count: 2 } },
    ]);
    expect(
      syncNoteWords(
        "2 copies in invitees' calendars left out, and the run invites no user in the target: it " +
          'does not take EventRelation. To invite them, add EventRelation to its objects',
      ),
    ).toEqual([{ key: `${NOTES}.eventCopiesOfNobody`, params: { count: 2 } }]);
    const series = (count: number, its: string, own: string): string =>
      `${count} series left out: the platform would make ${its} occurrences a second time, and ` +
      `each one read is written as ${own}`;
    expect(syncNoteWords(series(1, 'its', 'an event of its own'))).toEqual([
      { key: `${NOTES}.seriesOfEvents`, params: { count: 1 } },
    ]);
    expect(syncNoteWords(series(3, 'their', 'a task of its own'))).toEqual([
      { key: `${NOTES}.seriesOfTasks`, params: { count: 3 } },
    ]);
  });

  it('knows a note by either form of its count', () => {
    const contacts = (count: number, rest: string): string =>
      `PERSON_ACCOUNT_NOT_WRITTEN: ${count} Contact ${rest} this run could not write. The lines ` +
      'of Account say why: put that right and run the Sync again, the contacts come with their ' +
      'accounts.';
    const one = 'record held back, not sent: it is the contact of a person account';
    const many = 'records held back, not sent: they are contacts of person accounts';
    for (const [count, rest] of [
      [1, one],
      [7, many],
    ] as const) {
      expect(syncNoteWords(contacts(count, rest))).toEqual([
        { key: `${NOTES}.heldPersonAccountRefused`, params: { count } },
      ]);
    }
  });

  it('knows the file notes of a simulation kept before they said what a removal deletes', () => {
    const gone = (how: string): string =>
      `2 file(s) an earlier run copied are no longer in the target, deleted there or ${how} a ` +
      'sandbox refresh: they count as not copied yet.';
    const mapFull = (frees: string, button: string): string =>
      '4 file(s) were not copied: this configuration keeps the record of 100 copied files at ' +
      `most, which it holds already. ${frees} frees the entries of the files that run copied: ` +
      `${button} what this run created on its History entry, or --remove on the command line.`;
    for (const said of [gone('gone with'), gone('by')]) {
      expect(syncNoteWords(said), said).toEqual([
        { key: `${NOTES}.filesGone`, params: { count: 2 } },
      ]);
    }
    for (const said of [
      mapFull('Removing an earlier run of it', 'Remove'),
      mapFull('Deleting what an earlier run of it created', 'Delete'),
    ]) {
      expect(syncNoteWords(said)?.[0]?.key, said).toBe(`${NOTES}.filesMapFull`);
    }
  });

  it('tells a note of several sentences sentence by sentence', () => {
    expect(
      syncNoteWords(
        '2 record(s) would be linked to the relation the target holds of their contact with its ' +
          'account, not inserted: an update gives it the fields it holds empty (Roles), and it ' +
          'keeps its own value of IsActive, StartDate, which the source holds another of.',
      )?.map(({ key }) => key),
    ).toEqual([`${NOTES}.relationsHeld`, `${NOTES}.relationsGiven`, `${NOTES}.relationsKept`]);
  });

  it('tells each item of a list, one whose own words hold a semicolon included', () => {
    const [note] =
      syncNoteWords(
        '2 record(s) an earlier run of this configuration left without AccountId would still ' +
          "lack it: the target's automation refused the update for one of its limits (Too many " +
          "SOQL queries; 101); lower the object's batch size, and the next run sets it a " +
          'smaller call at a time.',
      ) ?? [];
    expect(note).toEqual({
      key: `${NOTES}.owedKept`,
      params: {
        count: 2,
        fields: 'AccountId',
        why: [
          {
            key: 'sync.written.owedWhy.limit',
            params: { refusal: 'Too many SOQL queries; 101' },
          },
          { key: `${NOTES}.targetWords`, params: { refusal: 'Too many SOQL queries; 101' } },
        ],
      },
    });
  });

  it('keeps a reason in brackets as it was written, and says it holds none', () => {
    const notDescribed = (why: string): string =>
      `The target org did not describe Case${why}, so what it takes could not be told and none ` +
      'of its records were sent.';
    expect(syncNoteWords(notDescribed(' (ETIMEDOUT)'))?.[0].params).toEqual({
      object: 'Case',
      why: ' (ETIMEDOUT)',
    });
    expect(syncNoteWords(notDescribed(''))?.[0].params).toEqual({ object: 'Case', why: '' });
  });

  it.each([
    '(Run full next time, on the Saved tab)',
    '("Run full next time" beside the configuration, or its mode set to full)',
  ])('tells a note of files a run kept in the history as one of today: %s', (how) => {
    expect(
      syncNoteWords(
        '3 of them hang on records this run does not read: a run that reads their object whole ' +
          `copies them again ${how}.`,
      ),
    ).toEqual([{ key: `${NOTES}.filesUnhung`, params: { count: 3 } }]);
  });

  it('gives nothing for a note no wording recognizes, whole or in part', () => {
    expect(syncNoteWords('INVALID_FIELD: No such column')).toBeUndefined();
    expect(syncNoteWords('')).toBeUndefined();
    // One sentence known and the next not: told in part, the rest would be lost.
    expect(
      syncNoteWords("The standard price book is matched to the target org's, never written. More."),
    ).toBeUndefined();
  });
});

describe('syncNoteKeys', () => {
  it('names each key a note is told by once', () => {
    const keys = syncNoteKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain(`${NOTES}.emptyUpsertKey`);
    expect(keys).toContain('sync.written.owedWhy.limit');
  });
});
