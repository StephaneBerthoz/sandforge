import { describe, expect, it } from 'vitest';
import type { ForgeUndoObjectResult } from '@sandforge/shared';
import { filesLeftLine, removalCounts, uncheckedLines } from './removalCounts.js';

const objectOf = (counts: Partial<ForgeUndoObjectResult>): ForgeUndoObjectResult => ({
  objectApiName: 'Contact',
  planned: 9,
  deleted: 0,
  alreadyGone: 0,
  keptChanged: 0,
  keptDependents: 0,
  refused: 0,
  heldBy: [],
  unchecked: [],
  reasons: [],
  ...counts,
});

describe('removalCounts', () => {
  it('says each count that is not zero, and nothing of one that is', () => {
    expect(removalCounts(objectOf({}))).toBe('');
    expect(
      removalCounts(
        objectOf({
          deleted: 1,
          alreadyGone: 1,
          notVisible: 1,
          acceptedGone: 1,
          keptChanged: 1,
          keptDependents: 1,
          heldBy: ['Case'],
          refused: 1,
          notReached: 1,
        }),
        'load',
      ),
    ).toBe(
      '1 deleted, 1 already gone, 1 not visible to this user (neither found nor in the recycle ' +
        'bin), 1 found nowhere, settled as gone at your word (--accept-not-visible), 1 kept, ' +
        'changed since the load, 1 kept for records that stay (Case), 1 refused, 1 not reached',
    );
  });

  it('says of a record not found that the recycle bin could not be read, when it could not', () => {
    expect(removalCounts(objectOf({ notVisible: 2, binUnread: true }))).toBe(
      '2 not visible to this user (not found, and the recycle bin could not be read)',
    );
  });
});

describe('what a removal says beside its counts', () => {
  it('names the files that stay, and that there are more', () => {
    expect(filesLeftLine({ count: 1, names: ['A.pdf'] })).toBe(
      '1 file(s) attached to them stay in the org, as the run did not create them: A.pdf',
    );
    expect(filesLeftLine({ count: 3, names: ['A.pdf', 'B.pdf'] }, 'rewind')).toBe(
      '3 file(s) attached to them stay in the org, as the rewind did not create them: A.pdf, ' +
        'B.pdf, …',
    );
  });

  it('names the objects no one looked at, on one line, or says nothing', () => {
    expect(uncheckedLines([])).toEqual([]);
    expect(uncheckedLines(['ContentNote', 'Note'])).toEqual([
      'not checked, deleted with their parent: ContentNote, Note',
    ]);
  });
});
