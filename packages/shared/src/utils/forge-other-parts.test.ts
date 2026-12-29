import { describe, expect, it } from 'vitest';

import type { ForgeExecutionResult, ForgeRemovalPlan } from '../types/forge.types.js';
import { forgeOtherPartsLeft, forgeRunInLine } from './forge-other-parts.js';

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
