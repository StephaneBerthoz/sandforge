import { describe, expect, it } from 'vitest';
import type { ForgeUndoObjectResult } from '@sandforge/shared';
import { rewindLeftLines } from './rewindLeftLines.js';

const deletedOf = (counts: Partial<ForgeUndoObjectResult>): ForgeUndoObjectResult => ({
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

describe('rewindLeftLines', () => {
  it('says of a stopped rewind what the org refused it, what it kept and what it did not come to', () => {
    expect(
      rewindLeftLines({
        status: 'cancelled',
        deleted: [
          deletedOf({
            refused: 2,
            reasons: ['DELETE_FAILED: in use'],
            keptDependents: 3,
            heldBy: ['Task'],
            heldByRefused: 1,
            refusedHolders: ['Order'],
            notReached: 4,
          }),
        ],
        restored: [
          {
            objectApiName: 'Account',
            planned: 3,
            restored: 1,
            keptChanged: 1,
            alreadyGone: 0,
            refused: 0,
            notKept: 0,
            notReached: 1,
            reasons: [],
          },
        ],
        undeleted: [],
        recreated: [
          { objectApiName: 'Case', planned: 2, created: 0, refused: 0, notReached: 2, reasons: [] },
        ],
      }),
    ).toEqual([
      '  Contact 2 — refused: DELETE_FAILED: in use',
      '  Contact 2 — to delete, kept: records hang from them (Task)',
      '  Contact 1 — to delete, kept: they go with records the org refused to delete (Order)',
      '  Contact 4 — to delete, not reached: the rewind stopped before them',
      '  Account 1 — to give back, changed since the preview: left as they are',
      '  Account 1 — to give back, not reached: the rewind stopped before them',
      '  Case 2 — to make again, not reached: the rewind stopped before them',
    ]);
  });

  it('leaves to what still differs what one that went through left, but for what was gone already', () => {
    expect(
      rewindLeftLines({
        status: 'partial',
        deleted: [deletedOf({ refused: 2, alreadyGone: 1 })],
        restored: [],
        undeleted: [],
      }),
    ).toEqual([
      '  Contact 1 — to delete, gone already: with a record this rewind deleted, or deleted by ' +
        'someone since the preview',
    ]);
  });

  it('leaves the duplicate record sets it kept to the line that says them', () => {
    const sets = deletedOf({ objectApiName: 'DuplicateRecordSet', refused: 2, notReached: 1 });
    expect(
      rewindLeftLines({ status: 'cancelled', deleted: [sets], restored: [], undeleted: [] }),
    ).toEqual(['  DuplicateRecordSet 1 — to delete, not reached: the rewind stopped before them']);
  });
});
