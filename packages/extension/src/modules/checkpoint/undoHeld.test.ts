import { describe, expect, it } from 'vitest';
import type { ForgeUndoObjectResult } from '@sandforge/shared';
import { heldOnUndo, heldResidual } from './undoHeld.js';

const ONE = '02s000000000001AAA';
const TWO = '02s000000000002AAA';

const objectOf = (counts: Partial<ForgeUndoObjectResult>): ForgeUndoObjectResult => ({
  objectApiName: 'EmailMessage',
  planned: 2,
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

describe('what an undo keeps for what hangs from it', () => {
  it('is nothing of an object it kept none of', () => {
    expect(heldOnUndo([objectOf({ refused: 1 })], () => ({ count: 1, ids: [ONE] }))).toEqual([]);
  });

  it('is said with the objects of what hangs from it, and its ids', () => {
    const held = heldOnUndo([objectOf({ keptDependents: 1, heldBy: ['Task'] })], () => ({
      count: 1,
      ids: [ONE],
    }));

    expect(heldResidual(held)).toEqual([
      {
        objectApiName: 'EmailMessage',
        reason: 'kept',
        count: 1,
        ids: [ONE],
        message:
          'Kept: records changed or added since the rewind hang from them (Task), and Undo ' +
          'deletes none of those.',
      },
    ]);
  });

  it('names no id when others were left too, for another reason', () => {
    const held = heldOnUndo(
      [objectOf({ keptDependents: 1, refused: 1, heldBy: ['Task'] })],
      () => ({ count: 2, ids: [ONE, TWO] }),
    );

    expect(heldResidual(held)).toEqual([expect.objectContaining({ count: 1, ids: [] })]);
  });

  it('says apart what goes with a record the org refused, and what could not be read', () => {
    const held = heldOnUndo(
      [
        objectOf({
          planned: 6,
          keptDependents: 6,
          heldBy: ['Task'],
          heldUnread: 2,
          heldByRefused: 1,
          refusedHolders: ['Order'],
        }),
      ],
      () => undefined,
    );

    expect(heldResidual(held).map(({ count, message }) => [count, message])).toEqual([
      [3, expect.stringContaining('(Task)')],
      [1, 'Kept: they go with records the org refused to delete (Order).'],
      [2, 'Kept: what hangs from them could not be read, so Undo did not delete them.'],
    ]);
  });
});
