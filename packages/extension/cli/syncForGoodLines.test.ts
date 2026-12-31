import { describe, expect, it } from 'vitest';
import {
  mayNotComeBackAloneWords,
  mayNotComeBackWords,
  relationsMadeAgainWords,
} from '../src/modules/sync/deletionTies.js';
import { goneAlongUnreadWords, wouldGoAlongWords } from '../src/modules/sync/goneAlong.js';
import { RUN_NOTES } from '../src/modules/sync/runNotes.js';
import { saysForGood, syncForGoodLines } from './syncForGoodLines.js';

describe('the notes of a Sync on what its removal cannot bring back', () => {
  it.each([
    ['records a run deleted before one they hang from', RUN_NOTES.notComingBack(2, 'Contact')],
    ['records restored only with another', RUN_NOTES.restoredOnlyWithAnother(2, 'CaseComment')],
    ['relations of contacts not kept', RUN_NOTES.relationsUnkept(1, 'the disk is full')],
    ['relations of contacts not read', RUN_NOTES.relationsUnread('QUERY_TIMEOUT')],
    ['records a dry run would lose so', mayNotComeBackWords(2, 'Contact')],
    ['those a dry run would lose alone', mayNotComeBackAloneWords(2, 'CaseComment')],
  ])('hold the words they are told by: %s', (_what, note) => {
    expect(saysForGood(note)).toBe(true);
  });

  it('are not those on relations the removal makes again', () => {
    expect(saysForGood(RUN_NOTES.relationsMadeAgain(1))).toBe(false);
    expect(saysForGood(relationsMadeAgainWords(1))).toBe(false);
  });

  it('are read of every object a dry run went over', () => {
    const contacts = mayNotComeBackWords(2, 'Contact');
    const cases = mayNotComeBackWords(3, 'Case');
    expect(
      syncForGoodLines([
        { notes: [contacts] },
        { notes: ['Its filter reads a formula.', cases] },
        {},
      ]),
    ).toEqual([contacts, cases]);
  });

  it('stand beside those on what the target would delete along, and on what of it was not read', () => {
    const along = wouldGoAlongWords(2, 'Account', [{ objectApiName: 'Task', records: 3 }]);
    const unread = goneAlongUnreadWords('Account', 'QUERY_TIMEOUT');

    expect(syncForGoodLines([{ notes: ['Its filter reads a formula.', along, unread] }])).toEqual([
      along,
      unread,
    ]);
  });

  it('are none for a dry run whose removal would bring back all it deletes', () => {
    expect(syncForGoodLines([{ notes: ['Its filter reads a formula.'] }])).toEqual([]);
  });
});
