import { describe, expect, it } from 'vitest';

import type { ForgeExecutionResult, ForgeRemovalPlan } from '../types/forge.types.js';
import {
  forgeCutInItsLine,
  forgeLineOfRuns,
  forgeOtherPartsLeft,
  forgeRemovedInItsLine,
  forgeRewoundRun,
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

  it('leaves out a run a rewind took back whole, and keeps one it took back in part', () => {
    const rewound = (whole: boolean) => (run: ForgeExecutionResult) =>
      run.forgeId === 'again' ? { whole, at: '2026-01-04T00:00:00.000Z' } : undefined;
    expect(forgeWentOnSince(first, [again, first], rewound(true))).toBeUndefined();
    expect(forgeWentOnSince(first, [again, first], rewound(false))?.forgeId).toBe('again');
    // Taken back in part, it is no run to go on from: one of its line that is comes first.
    const other = entry('other', [ID(3)], { ...at(1), retryOf: 'first' });
    expect(forgeWentOnSince(first, [again, other, first], rewound(false))?.forgeId).toBe('other');
  });

  it('leaves out a run built on records gone since, once it holds none of its own', () => {
    // The last one created nothing: there is nothing of it to delete, and it
    // can be retried no more, the records it links to being gone.
    const history = [{ ...last, createdCount: 0 }, { ...again, ...undone(0) }, first];
    expect(forgeWentOnSince(first, history)).toBeUndefined();
    const lost = { mayHaveBeenWritten: [{ objectApiName: 'Case', sourceIds: ['k'] }] };
    expect(forgeWentOnSince(first, [{ ...last, ...lost }, ...history.slice(1)])?.forgeId).toBe(
      'last',
    );
    // Recorded before runs named what they created: its count alone says it.
    const counted = { idRemapCreated: undefined, idRemapCount: 2 };
    expect(forgeWentOnSince(first, [{ ...last, ...counted }, ...history.slice(1)])?.forgeId).toBe(
      'last',
    );
  });

  it('reads a history whose runs name each other, or one that is gone', () => {
    const round = entry('round', [], { ...at(2), retryOf: 'loop' });
    const loop = entry('loop', [], { ...at(3), retryOf: 'round' });
    expect(forgeWentOnSince(first, [round, loop, first])).toBeUndefined();
    expect(forgeWentOnSince({ forgeId: 'gone' }, [again])).toBeUndefined();
    expect(forgeWentOnSince({ forgeId: 'first' }, [again])?.forgeId).toBe('again');
  });
});

describe('forgeCutInItsLine', () => {
  const first = entry('first', [ID(1)]);
  const again = entry('again', [ID(2)], { retryOf: 'first' });
  const undo = {
    removedAt: '2026-01-04T00:00:00.000Z',
    deleted: 1,
    alreadyGone: 0,
    kept: 1,
    refused: 0,
  };

  it('names the run whose records were deleted or rewound since, the run asked about or one before it', () => {
    expect(forgeCutInItsLine(again, [again, first])).toBeUndefined();
    expect(forgeCutInItsLine(again, [again, { ...first, undo }])?.forgeId).toBe('first');
    const rewound = (of: string) => (run: ForgeExecutionResult) =>
      run.forgeId === of ? { whole: false, at: '2026-01-04T00:00:00.000Z' } : undefined;
    expect(forgeCutInItsLine(again, [again, first], rewound('first'))?.forgeId).toBe('first');
    expect(forgeCutInItsLine(first, [again, first], rewound('again'))).toBeUndefined();
  });
});

describe('forgeRewoundRun', () => {
  const ran = entry('ran', [ID(1)], {
    timestamp: '2026-01-01T10:00:00.000Z',
    duration: 60_000,
    createdCount: 1,
  });

  it('is its target, its span, what it created records of and the checkpoint it took first', () => {
    expect(forgeRewoundRun(ran)).toEqual({
      orgId: 'org-dev',
      startedAt: '2026-01-01T09:59:00.000Z',
      endedAt: '2026-01-01T10:00:00.000Z',
      objects: ['Account'],
    });
    const checkpoint = { state: 'taken', checkpointId: 'ck-1' };
    expect(forgeRewoundRun({ ...ran, checkpoint } as ForgeExecutionResult)?.checkpointId).toBe(
      'ck-1',
    );
  });

  it('is nothing of a run that wrote nothing, or whose org or date is not known', () => {
    for (const change of [{ createdCount: 0 }, { targetOrgId: undefined }, { timestamp: 'x' }]) {
      expect(forgeRewoundRun({ ...ran, ...change })).toBeUndefined();
    }
  });
});
