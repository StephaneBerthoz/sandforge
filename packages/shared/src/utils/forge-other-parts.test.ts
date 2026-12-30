import { describe, expect, it } from 'vitest';

import type { ForgeExecutionResult, ForgeRemovalPlan } from '../types/forge.types.js';
import {
  forgeLineOfRuns,
  forgeOtherPartsLeft,
  forgeRemovedInItsLine,
  forgeRunInLine,
  forgeWentOnSince,
} from './forge-other-parts.js';

const ID = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;

/** A run's history entry, with what its line and its records read of it. */
function entry(
  forgeId: string,
  created: string[],
  fields: Partial<ForgeExecutionResult> = {},
): ForgeExecutionResult {
  return {
    forgeId,
    targetOrgId: 'org-dev',
    idRemapTable: Object.fromEntries(created.map((id) => [id, id])),
    idRemapCreated: created.length > 0 ? [{ objectApiName: 'Account', sourceIds: created }] : [],
    ...fields,
  } as unknown as ForgeExecutionResult;
}

describe('forgeOtherPartsLeft', () => {
  const cut = entry('cut', [ID(1), ID(2)], { journalId: 'j1', journalPart: 0 });

  it('finds what the part a run took up still holds, by the run it names and by their journal', () => {
    for (const link of [{ retryOf: 'cut' }, { journalId: 'j1', journalPart: 1 }]) {
      const resumed = entry('resumed', [], link);
      expect(forgeOtherPartsLeft(resumed, [resumed, cut])).toEqual([
        { forgeId: 'cut', records: 2 },
      ]);
      // A run just ended, whose entry the history does not hold yet.
      expect(forgeOtherPartsLeft(resumed, [cut])).toEqual([{ forgeId: 'cut', records: 2 }]);
    }
  });

  it('finds those of a part the history dropped, by the plan kept of it', () => {
    const plan = {
      forgeId: 'cut',
      targetOrgId: 'org-dev',
      objects: [{ objectApiName: 'Account', ids: [ID(1)] }],
      inJournal: undefined,
    } as unknown as ForgeRemovalPlan;
    expect(forgeOtherPartsLeft(entry('resumed', [], { retryOf: 'cut' }), [plan])).toEqual([
      { forgeId: 'cut', records: 1 },
    ]);
  });

  it('leaves out a run of its own, one of another org, and one with nothing left', () => {
    const resumed = entry('resumed', [], { retryOf: 'cut' });
    expect(forgeOtherPartsLeft(resumed, [entry('apart', [ID(3)])])).toEqual([]);
    expect(forgeOtherPartsLeft(resumed, [{ ...cut, targetOrgId: 'org-other' }])).toEqual([]);
    expect(
      forgeOtherPartsLeft(resumed, [
        entry('cut', [ID(1)], {
          undo: {
            removedAt: '2026-01-01T00:00:00.000Z',
            deleted: 1,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        }),
      ]),
    ).toEqual([]);
  });
});

describe('forgeRunInLine', () => {
  it('names the journal a plan keeps its ids in, as an entry names its own', () => {
    expect(forgeRunInLine(entry('cut', [], { journalId: 'j1' }))).toEqual({
      forgeId: 'cut',
      journalId: 'j1',
    });
    expect(
      forgeRunInLine({
        forgeId: 'cut',
        retryOf: 'first',
        objects: [],
        inJournal: { journalId: 'j1', part: 0, left: [] },
      } as unknown as ForgeRemovalPlan),
    ).toEqual({ forgeId: 'cut', retryOf: 'first', journalId: 'j1' });
  });
});

describe('the line of a run', () => {
  const history = [
    { forgeId: 'third', retryOf: 'second' },
    { forgeId: 'second', retryOf: 'first' },
    { forgeId: 'first' },
    { forgeId: 'orphan', retryOf: 'dropped' },
    { forgeId: 'loop', retryOf: 'loop' },
  ];
  const line = (forgeId: string) =>
    forgeLineOfRuns(
      history.find((run) => run.forgeId === forgeId),
      history,
    ).map((run) => run?.forgeId);

  it('goes back from a run to the one it retried or resumed, to the first', () => {
    expect(line('third')).toEqual(['third', 'second', 'first']);
    expect(line('first')).toEqual(['first']);
    expect(line('unknown')).toEqual([]);
  });

  it('says where the history no longer holds a run it names, and never goes round', () => {
    expect(line('orphan')).toEqual(['orphan', undefined]);
    expect(line('loop')).toEqual(['loop']);
  });

  it('names the run of the line whose records were removed', () => {
    const undo = {
      removedAt: '2026-01-02T00:00:00.000Z',
      deleted: 3,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };
    const removed = [
      { forgeId: 'second', retryOf: 'first' },
      { forgeId: 'first', undo },
    ];

    expect(forgeRemovedInItsLine(removed[0], removed)?.forgeId).toBe('first');
    expect(forgeRemovedInItsLine(history[0], history)).toBeUndefined();
  });
});

describe('forgeWentOnSince', () => {
  const at = (day: number): Partial<ForgeExecutionResult> => ({
    timestamp: `2026-01-0${day}T00:00:00.000Z`,
  });
  const first = entry('first', [ID(1)], at(1));
  const again = entry('again', [ID(2)], { ...at(2), retryOf: 'first' });
  const last = entry('last', [], { ...at(3), retryOf: 'again' });
  const undone = (kept: number): Partial<ForgeExecutionResult> => ({
    undo: { removedAt: '2026-01-04T00:00:00.000Z', deleted: 1, alreadyGone: 0, kept, refused: 0 },
  });

  it('names the last run built on it, whichever order the history lists them in', () => {
    for (const history of [
      [last, again, first],
      [first, again, last],
    ]) {
      expect(forgeWentOnSince(first, history)?.forgeId).toBe('last');
      expect(forgeWentOnSince(again, history)?.forgeId).toBe('last');
      expect(forgeWentOnSince(last, history)).toBeUndefined();
    }
  });

  it('leaves out a run whose records were deleted, and keeps one that has some left', () => {
    expect(forgeWentOnSince(first, [{ ...again, ...undone(0) }, first])).toBeUndefined();
    expect(forgeWentOnSince(first, [{ ...again, ...undone(1) }, first])?.forgeId).toBe('again');
  });

  it('reads a history whose runs name each other, or one that is gone', () => {
    const round = entry('round', [], { ...at(2), retryOf: 'loop' });
    const loop = entry('loop', [], { ...at(3), retryOf: 'round' });
    expect(forgeWentOnSince(first, [round, loop, first])).toBeUndefined();
    expect(forgeWentOnSince({ forgeId: 'gone' }, [again])).toBeUndefined();
    expect(forgeWentOnSince({ forgeId: 'first' }, [again])?.forgeId).toBe('again');
  });
});
