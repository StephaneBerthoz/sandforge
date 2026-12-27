import { describe, expect, it } from 'vitest';
import { LockedSends, sentAgainForALockLines, type LockedRowAnswer } from './lockedSends.js';

/** Count each answer in turn, for one row known by `row`. */
function answers(sends: LockedSends, row: unknown, ...given: LockedRowAnswer[]): void {
  for (const answer of given) sends.answered('FeedItem', 'insert', row, answer);
}

describe('the rows a run sent again for a record lock', () => {
  it('counts each row once, how many times it went again at most, and what became of it', () => {
    const sends = new LockedSends();
    answers(sends, 'a', 'again', 'written');
    answers(sends, 'b', 'again', 'again', 'written');
    answers(sends, 'c', 'again', 'again', 'again', 'locked');
    answers(sends, 'd', 'again', 'refused');
    // Never refused for a lock: no one to count.
    answers(sends, 'e', 'written');
    answers(sends, 'f', 'refused');

    expect(sends.summary()).toEqual({
      sentAgainForALock: [
        {
          objectApiName: 'FeedItem',
          write: 'insert',
          rows: 4,
          written: 2,
          stillLocked: 1,
          tries: 3,
        },
      ],
    });
    expect(sends.note('FeedItem')).toBe(
      ', 4 refused for a record lock and sent again, up to 3 times: 2 written, 1 still refused ' +
        'for the lock, 1 refused for another reason',
    );
  });

  it('follows a row the target then refuses on its fields, written once sent without them', () => {
    const sends = new LockedSends();
    answers(sends, 'a', 'again', 'goes-on', 'written');

    expect(sends.note('FeedItem')).toBe(
      ', 1 refused for a record lock and sent again, once: 1 written',
    );
  });

  it('counts no row a cancel kept from going again, and one it kept from going once more as still refused', () => {
    const sends = new LockedSends();
    answers(sends, 'never sent again', 'again');
    expect(sends.summary()).toEqual({});
    expect(sends.note('FeedItem')).toBe('');

    answers(sends, 'sent again once', 'again', 'again');
    expect(sends.summary().sentAgainForALock).toMatchObject([
      { rows: 1, written: 0, stillLocked: 1, tries: 1 },
    ]);
  });

  it('says on each line of an object what its last one did not, and nothing twice', () => {
    const sends = new LockedSends();
    answers(sends, 'a', 'again', 'written');
    expect(sends.note('FeedItem')).toContain('1 refused for a record lock');
    expect(sends.note('FeedItem')).toBe('');
    answers(sends, 'b', 'again', 'written');
    answers(sends, 'c', 'again', 'written');
    expect(sends.note('FeedItem')).toContain(', 2 refused for a record lock');
    expect(sends.note('Contact')).toBe('');
  });

  it('keeps the updates of an object apart from its rows, off the line of its write', () => {
    const sends = new LockedSends();
    sends.answered('Contact', 'update', '003000000000001AAA', 'again');
    sends.answered('Contact', 'update', '003000000000001AAA', 'written');

    expect(sends.note('Contact')).toBe('');
    expect(sends.summary().sentAgainForALock).toEqual([
      { objectApiName: 'Contact', write: 'update', rows: 1, written: 1, stillLocked: 0, tries: 1 },
    ]);
  });

  it('counts a call of rows at volume', () => {
    const sends = new LockedSends();
    for (let row = 0; row < 200_000; row++) answers(sends, row, 'again', 'written');
    expect(sends.summary().sentAgainForALock).toMatchObject([{ rows: 200_000, written: 200_000 }]);
  });

  it('prints them for the command line, a line per object and kind of write, nothing without any', () => {
    expect(
      sentAgainForALockLines([
        {
          objectApiName: 'FeedItem',
          write: 'insert',
          rows: 2006,
          written: 2006,
          stillLocked: 0,
          tries: 2,
        },
        {
          objectApiName: 'Contact',
          write: 'update',
          rows: 3,
          written: 2,
          stillLocked: 1,
          tries: 3,
        },
      ]),
    ).toEqual([
      '',
      'refused because the target could not lock a record their write needed ' +
        '(UNABLE_TO_LOCK_ROW), and sent again (2 object(s)):',
      '  FeedItem  2006 record(s), up to 2 times: 2006 written',
      '  Contact  3 update(s), up to 3 times: 2 written, 1 still refused for the lock',
    ]);
    expect(sentAgainForALockLines([])).toEqual([]);
    expect(sentAgainForALockLines(undefined)).toEqual([]);
  });
});
