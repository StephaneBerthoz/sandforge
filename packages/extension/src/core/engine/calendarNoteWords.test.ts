import {
  runNoteWords,
  runTitleWords,
  syncNoteWords,
  type EventInvitesNobody,
} from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { COPIES_FOR_INVITEES, SERIES } from '../common/calendarRows.js';
import {
  A_USER,
  leftToThePlatformNote,
  leftToThePlatformReason,
  leftToThePlatformSummary,
  writtenBy,
  type LeftToThePlatform,
} from '../common/platformRecords.js';

const [EVENTS] = SERIES['Event'];
const [TASKS] = SERIES['Task'];
const COPY = { key: 'runNotes.noun.eventCopy', params: {} };
const A_SERIES = { key: 'runNotes.noun.series', params: {} };

const said = (line: string): unknown => runNoteWords(line)?.words;

describe('what a run says of the rows of a calendar no copy sends, as the panel is told it', () => {
  it.each<[LeftToThePlatform, string, object]>([
    [{ rows: COPIES_FOR_INVITEES }, 'eventCopy', {}],
    [{ rows: COPIES_FOR_INVITEES, through: 'EventId' }, 'underEventCopy', { field: 'EventId' }],
    [{ rows: EVENTS }, 'seriesOfEvents', {}],
    [{ rows: TASKS }, 'seriesOfTasks', {}],
    [{ rows: EVENTS, through: 'EventId' }, 'underSeries', { field: 'EventId' }],
  ])('says why a clone did not write %o', (why, key, params) => {
    expect(said(leftToThePlatformReason(why))).toEqual([{ key: `runNotes.forge.${key}`, params }]);
  });

  it.each<EventInvitesNobody>(['owners', 'relations', 'ownersAndRelations'])(
    'says why a clone invites nobody, and what has them invited: %s',
    (invitesNobody) => {
      const why = { rows: COPIES_FOR_INVITEES, invitesNobody };
      expect(said(leftToThePlatformReason(why))).toEqual([
        {
          key: 'runNotes.forge.eventCopyOfNobody',
          params: { nobody: [{ key: `runNotes.forge.invites.${invitesNobody}`, params: {} }] },
        },
      ]);
    },
  );

  it('names, in the title of a line, what the records are of', () => {
    const titleOf = (why: LeftToThePlatform): unknown =>
      runTitleWords(leftToThePlatformSummary(2, why));
    const at = (noun: object): object => ({
      key: 'runNotes.title.records.lookupAt',
      params: { field: 'EventId', noun: [noun], count: 2 },
    });
    expect(titleOf({ rows: COPIES_FOR_INVITEES, through: 'EventId' })).toEqual(at(COPY));
    expect(titleOf({ rows: EVENTS, through: 'EventId' })).toEqual(at(A_SERIES));
  });

  it('says of a record an Autopilot run wrote without its lookup what the record it names is', () => {
    const without = (what: string, rows: LeftToThePlatform['rows']): unknown =>
      said(
        `PARENT_NOT_WRITTEN: the Event record its Parent__c names was not written: it ${what} ` +
          `${rows.noun}, which ${writtenBy(rows)}, and this record keeps its Parent__c empty.`,
      );
    const held = (key: string, noun: object): object[] => {
      const params = { parent: 'Event', field: 'Parent__c', noun: [noun] };
      return [
        { key: `runNotes.parent.${key}`, params },
        { key: 'runNotes.parent.keptEmpty', params },
      ];
    };
    expect(without('is a', COPIES_FOR_INVITEES)).toEqual(held('noRunWrites', COPY));
    expect(without('hangs from a', EVENTS)).toEqual(held('platformWrites', A_SERIES));
    expect(without('hangs from a', A_USER)).toEqual(
      held('platformWrites', { key: 'runNotes.noun.user', params: {} }),
    );
  });

  it('says of a Sync the rows that hang from a series or from a copy', () => {
    const under = (rows: LeftToThePlatform['rows']): unknown =>
      syncNoteWords(leftToThePlatformNote(3, { rows, through: 'EventId' }));
    const params = { count: 3, field: 'EventId' };
    expect(under(EVENTS)).toEqual([{ key: 'syncNotes.underSeries', params }]);
    expect(under(COPIES_FOR_INVITEES)).toEqual([{ key: 'syncNotes.underEventCopies', params }]);
  });
});
