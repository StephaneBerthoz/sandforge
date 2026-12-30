import { describe, expect, it } from 'vitest';
import type { MaskingHistoryObject } from '@sandforge/shared';

import {
  historyLines,
  historyQuestionWords,
  historyRefusedLine,
  historyResultLines,
  historyToDelete,
} from './maskingHistoryWords';

/** What a line asks with --purge-history alone. */
const PURGE = { purgeHistory: true };

describe('historyLines and historyRefusedLine', () => {
  const contact = {
    objectApiName: 'Contact',
    historyObject: 'ContactHistory',
    trackedFields: ['Email', 'Phone'],
    rows: 12,
    atLeast: true as const,
    deletable: true,
  };

  it('says at least past the records counted, and whether --purge-history deletes them', () => {
    expect(historyLines([contact], {})).toEqual([
      '  Contact: its field history (ContactHistory) keeps Email, Phone; at least 12 line(s) ' +
        'already hold their values for these records; a run adds a line per record and field it ' +
        'changes, the original value with it',
      '    --purge-history would delete those lines of the records it masks, for good',
    ]);
    expect(historyLines([contact], PURGE)[1]).toContain('--purge-history deletes those lines');
    expect(historyLines(undefined, PURGE)).toEqual([]);
  });

  it('says what the org would not tell, and refuses a delete only where it was asked and cannot be made', () => {
    const unread = { ...contact, trackedFields: [], deletable: false, unread: 'View Setup' };
    const lines = historyLines([unread], {});
    expect(lines[1]).toBe('    not read: View Setup');
    expect(lines[2]).toContain('Enable Delete from Field History');
    expect(historyRefusedLine([unread], false)).toBeUndefined();
    expect(historyRefusedLine([contact], true)).toBeUndefined();
    expect(historyRefusedLine([unread], true)).toMatch(/HISTORY_NOT_DELETABLE\)$/);
  });
});

describe('a field tracked without its value', () => {
  // A long text or a rich text: the org writes its line with no old value nor new.
  const caseHistory = {
    objectApiName: 'Case',
    historyObject: 'CaseHistory',
    trackedFields: [],
    withoutValue: ['Description'],
    rows: 0,
    deletable: false,
  };

  it('says it tracked without its value, and neither a delete nor the two gestures', () => {
    expect(historyLines([caseHistory], PURGE)).toEqual([
      '  Case: its field history (CaseHistory): Description is tracked without its value; 0 ' +
        'line(s) already hold their values for these records; a run adds a line per record and ' +
        'field it changes, with no value in it',
    ]);
    expect(historyRefusedLine([caseHistory], true)).toBeUndefined();
  });

  it('says it beside the fields tracked with their value', () => {
    const lines = historyLines(
      [{ ...caseHistory, trackedFields: ['SuppliedEmail'], deletable: true }],
      {},
    );
    expect(lines[0]).toContain('keeps SuppliedEmail');
    expect(lines[1]).toBe(
      '    Description is tracked without its value: its lines hold none, and are neither counted ' +
        'nor deleted',
    );
  });
});

describe('the feed of what a run masks', () => {
  const feed: MaskingHistoryObject = {
    objectApiName: 'Contact',
    historyObject: 'ContactFeed',
    feed: true,
    trackedFields: ['FirstName', 'LastName'],
    rows: 12,
    deletable: true,
  };

  it('says the posts that hold a value of what a run writes, that it asks for none, and what deletes them', () => {
    expect(historyLines([feed], {})).toEqual([
      '  Contact: the feed of its records (ContactFeed) keeps FirstName, LastName; 12 post(s) ' +
        'already hold their values for these records',
      '    a run asks Salesforce to make no post of what it writes; one is made all the same of ' +
        'a followed text of 255 characters or fewer it redacts, of a value that holds a control ' +
        'character, and of every record where the org refuses its SOAP API to the session',
      '    --purge-history would delete those posts of the records it masks, for good: nothing ' +
        'brings a post back; a post a person wrote stays',
    ]);
    expect(historyLines([feed], PURGE)[2]).toContain('--purge-history deletes those posts');
  });

  it('says nothing of a feed that holds none, and says one it could not read', () => {
    expect(historyLines([{ ...feed, rows: 0, trackedFields: [] }], PURGE)).toEqual([]);
    const unread = { ...feed, rows: undefined, trackedFields: [], unread: 'no access' };
    const lines = historyLines([unread], {});
    expect(lines[0]).toBe(
      '  Contact: the feed of its records (ContactFeed) may keep the values a run writes over',
    );
    expect(lines).toContain('    not read: no access');
    // The first two thousand posts of many held none: the others were not read.
    expect(historyLines([{ ...feed, rows: 0, atLeast: true, trackedFields: [] }], {})[0]).toContain(
      'none of the posts read, the first of many',
    );
  });

  it('says the posts people commented on kept unless they are asked for, and those of other fields too', () => {
    const talked = { ...feed, commented: 2, withOtherFields: 1 };
    const kept = historyLines([talked], PURGE);
    expect(kept[0]).toContain('12 post(s) already hold their values for these records, 2 of them');
    expect(kept[3]).toBe(
      '    those people commented on are kept, and still say the value: --purge-commented-posts ' +
        'deletes them too, their comments with them',
    );
    expect(kept[4]).toContain('1 of them also say(s) the change of a field the run does not write');
    expect(historyLines([talked], { ...PURGE, purgeCommentedPosts: true })[3]).toBe(
      '    --purge-commented-posts deletes those people commented on too, their comments with them',
    );
  });

  it('names the right it takes, and refuses the run that asked, where the user may not delete a post', () => {
    const closed = { ...feed, deletable: false };
    expect(historyLines([closed], {}).at(-1)).toContain('"Moderate Chatter"');
    const refused = historyRefusedLine([closed], true);
    expect(refused).toContain('the posts of its feed (ContactFeed)');
    expect(refused).not.toContain('Enable Delete from Field History');
    expect(refused).toMatch(/HISTORY_NOT_DELETABLE\)$/);
    expect(historyRefusedLine([{ ...closed, rows: 0 }], true)).toBeUndefined();
  });

  it('asks before a run with what it deletes: the lines, the posts, and the comments under them', () => {
    expect(historyQuestionWords([feed], {})).toBe('');
    expect(historyQuestionWords(undefined, PURGE)).toBe(
      ' The lines of field history of what it masks are then deleted, for good.',
    );
    expect(historyQuestionWords([feed], PURGE)).toContain('and the posts of its feed that hold');
    expect(
      historyQuestionWords([{ ...feed, commented: 1 }], { ...PURGE, purgeCommentedPosts: true }),
    ).toContain('those people commented on with their comments');
  });

  /** The same feed, as the end of a run names it. */
  const of = {
    ...{ objectApiName: feed.objectApiName, historyObject: feed.historyObject },
    ...{ trackedFields: feed.trackedFields, feed: true as const },
  };

  it('says at the end the posts deleted, kept for their comments and left', () => {
    expect(
      historyResultLines({
        purge: true,
        objects: [{ ...of, deleted: 9, refused: 1, left: 3, commented: 2, notReached: 4 }],
      }),
    ).toEqual([
      '  feed posts    ContactFeed            deleted 9  refused 1  left 3  commented on 2  ' +
        'not reached 4 masked record(s)',
    ]);
    expect(
      historyResultLines({ purge: false, objects: [{ ...of, left: 3, atLeast: true }] }),
    ).toEqual(['  feed posts    ContactFeed            left at least 3']);
    expect(historyResultLines({ purge: false, objects: [{ ...of, left: 3, made: 2 }] })).toEqual([
      '  feed posts    ContactFeed            left 3  made by this run 2',
    ]);
    expect(historyResultLines(undefined)).toEqual([]);
  });

  it('says not known, and why, what a run could not read, never none left', () => {
    const unread = { ...of, deleted: 0, refused: 0, notRead: 3, unread: 'QUERY_TIMEOUT' };
    expect(historyResultLines({ purge: true, objects: [unread] })).toEqual([
      '  feed posts    ContactFeed            deleted 0  refused 0  left not known  not known for ' +
        '3 masked record(s): QUERY_TIMEOUT',
    ]);
    const some = { ...of, left: 2, atLeast: true as const, notRead: 200, unread: 'QUERY_TIMEOUT' };
    expect(historyResultLines({ purge: false, objects: [some] })).toEqual([
      '  feed posts    ContactFeed            left at least 2  not known for 200 masked ' +
        'record(s): QUERY_TIMEOUT',
    ]);
    // A run that deletes takes it up again; one that only counts has nothing to.
    expect(historyToDelete({ objects: [unread] })).toBe(true);
    expect(historyToDelete({ objects: [{ deleted: 1, notReached: 2 }] })).toBe(true);
    expect(historyToDelete({ objects: [some, { deleted: 1 }] })).toBe(false);
    expect(historyToDelete(undefined)).toBe(false);
  });

  it('says at the end of a run that deleted lines of history that their archive was not read', () => {
    const lines = historyResultLines({
      purge: true,
      objects: [
        {
          ...{
            objectApiName: 'Contact',
            historyObject: 'ContactHistory',
            trackedFields: ['Email'],
          },
          ...{ deleted: 4, refused: 0, left: 0 },
        },
      ],
    });
    expect(lines).toEqual([
      '  field history ContactHistory         deleted 4  refused 0  left 0',
      '  Field Audit Trail, where the org keeps one, holds its own copy of such lines, which is not read.',
    ]);
  });
});
