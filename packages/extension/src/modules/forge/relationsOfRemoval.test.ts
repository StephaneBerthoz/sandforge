import type { ForgeRelationFilled, ForgeUndoMark } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  givesRelationsBack,
  relationsToEmptyOf,
  removalStepsOf,
  type RunThatFilled,
} from './relationsOfRemoval.js';

const relation = (n: number): ForgeRelationFilled => ({
  id: `07k00000000000${n}AAA`,
  fields: ['Roles'],
});
const TWO = [relation(1), relation(2)];
const markLeaving = (relationsLeft: number): ForgeUndoMark => ({
  removedAt: '2026-12-29T10:00:00.000Z',
  deleted: 3,
  alreadyGone: 0,
  kept: 0,
  refused: 0,
  relationsLeft,
});
const filled = (relations: ForgeRelationFilled[], records = 2): RunThatFilled => ({
  directRelations: { records, given: records, filled: { records, relations } },
});
/** A journal that names both, or whose file is gone. */
const journalOf = (relations: ForgeRelationFilled[] | undefined) => ({
  relationsFilledOf: vi.fn(async () => relations),
});

describe('relationsToEmptyOf', () => {
  it('takes them from the entry, or from the plan kept of the run, without reading a journal', async () => {
    const journal = journalOf(undefined);

    expect(await relationsToEmptyOf(filled(TWO), journal, false)).toEqual(TWO);
    expect(
      await relationsToEmptyOf(
        { relationsFilled: { records: 2, relations: TWO } },
        undefined,
        false,
      ),
    ).toEqual(TWO);
    expect(journal.relationsFilledOf).not.toHaveBeenCalled();
  });

  it('takes none of a run that filled none, nor once its removals gave them all back, unless asked again', async () => {
    expect(await relationsToEmptyOf({}, undefined, true)).toEqual([]);
    const done: RunThatFilled = { ...filled(TWO), undo: markLeaving(0) };
    expect(await relationsToEmptyOf(done, undefined, false)).toEqual([]);
    expect(await relationsToEmptyOf(done, undefined, true)).toEqual(TWO);
    // One kept as changed since: all are read again, those empty told apart then.
    const oneLeft: RunThatFilled = { ...filled(TWO), undo: markLeaving(1) };
    expect(await relationsToEmptyOf(oneLeft, undefined, false)).toEqual(TWO);
  });

  it('reads them from the journal of a run whose entry names none, or the first of them alone', async () => {
    const journal = journalOf(TWO);

    expect(
      await relationsToEmptyOf({ ...filled([]), journalId: 'run', journalPart: 1 }, journal, false),
    ).toEqual(TWO);
    expect(journal.relationsFilledOf).toHaveBeenLastCalledWith('run', 1);
    expect(
      await relationsToEmptyOf(
        {
          relationsFilled: { records: 2, relations: [relation(1)] },
          inJournal: { journalId: 'kept', part: 0 },
        },
        journal,
        false,
      ),
    ).toEqual(TWO);
    expect(journal.relationsFilledOf).toHaveBeenLastCalledWith('kept', 0);
  });

  it('says nothing can tell them once that journal is gone, or cannot be read', async () => {
    const run: RunThatFilled = { ...filled([]), journalId: 'run', journalPart: 0 };
    const unreadable = {
      relationsFilledOf: vi.fn(async () => {
        throw new Error('EACCES');
      }),
    };

    expect(await relationsToEmptyOf(run, journalOf(undefined), false)).toBeUndefined();
    expect(await relationsToEmptyOf(run, unreadable, false)).toBeUndefined();
    expect(await relationsToEmptyOf(filled([]), journalOf(TWO), false)).toBeUndefined();
  });
});

describe('givesRelationsBack', () => {
  it('says whether a removal updates relations: while some are left, or asked again', () => {
    expect(givesRelationsBack(filled(TWO), false)).toBe(true);
    expect(givesRelationsBack({ ...filled(TWO), undo: markLeaving(0) }, false)).toBe(false);
    expect(givesRelationsBack({ ...filled(TWO), undo: markLeaving(0) }, true)).toBe(true);
    expect(givesRelationsBack({}, true)).toBe(false);
  });
});

describe('removalStepsOf', () => {
  it('names the update of the relations apart from the deletes', () => {
    expect(removalStepsOf(['Contact', 'Order'], ['Order'], true)).toEqual({
      giveBack: ['AccountContactRelation'],
      setToDraft: ['Order'],
      delete: ['Contact', 'Order'],
    });
    expect(removalStepsOf(['Contact'], [], false)).not.toHaveProperty('giveBack');
  });
});
