import { describe, expect, it } from 'vitest';
import type { ForgeUndoObjectResult } from '@sandforge/shared';
import { undoLeftLines } from './undoLeftLines.js';

const deletedOf = (counts: Partial<ForgeUndoObjectResult>): ForgeUndoObjectResult => ({
  objectApiName: 'Contact',
  planned: 4,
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

describe('undoLeftLines', () => {
  it('says what the org refused with its words, or that it gave none', () => {
    expect(
      undoLeftLines({
        deleted: [deletedOf({ refused: 2, reasons: ['ENTITY_IS_LOCKED: locked'] })],
        restored: [],
        undeleted: [
          {
            objectApiName: 'Case',
            planned: 1,
            undeleted: 0,
            alreadyBack: 0,
            goneForGood: 0,
            refused: 1,
            reasons: [],
          },
        ],
      }),
    ).toEqual([
      '  Contact 2 — refused: ENTITY_IS_LOCKED: locked',
      '  Case 1 — refused: the org gave no reason',
    ]);
  });

  it('says what it could not see, found gone, did not reach, and what went along unlooked at', () => {
    expect(
      undoLeftLines({
        deleted: [
          deletedOf({ alreadyGone: 1, notVisible: 1, notReached: 2, unchecked: ['ContentNote'] }),
        ],
        restored: [],
        undeleted: [],
      }),
    ).toEqual([
      '  Contact 1 — gone already: with a record this undo deleted, or deleted by someone since ' +
        'the rewind',
      '  Contact 1 — not visible to this user (neither found nor in the recycle bin)',
      '  Contact 2 — not reached: the undo stopped before them',
      '  not checked, deleted with their parent: ContentNote',
    ]);
  });

  it('says what it could not give back nor bring back, and why', () => {
    expect(
      undoLeftLines({
        deleted: [],
        restored: [
          {
            objectApiName: 'Account',
            planned: 5,
            restored: 2,
            keptChanged: 0,
            alreadyGone: 1,
            refused: 0,
            notKept: 1,
            restoredWithout: 1,
            reasons: [],
          },
        ],
        undeleted: [
          {
            objectApiName: 'Case',
            planned: 1,
            undeleted: 0,
            alreadyBack: 0,
            goneForGood: 1,
            refused: 0,
            reasons: [],
          },
        ],
      }),
    ).toEqual([
      '  Account 1 — their values not given back: they are no longer in the org',
      '  Account 1 — their values from before the rewind are no longer kept on this machine',
      '  Account 1 — given back but for fields the org no longer takes, which keep the values of ' +
        'the rewind',
      "  Case 1 — no longer in the recycle bin: they can't come back",
    ]);
  });
});
