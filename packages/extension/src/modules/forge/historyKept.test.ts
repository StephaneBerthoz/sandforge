import { describe, expect, it } from 'vitest';
import type { ForgeExecutionResult } from '@sandforge/shared';

import { ForgeJournalRefusedError, journalRefusedNote } from './forgeAborted.js';
import { ENDED_RUNS_KEPT, historyKept, STOPPED_RUNS_KEPT } from './historyKept.js';

const run = (forgeId: string, over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
  ({ forgeId, status: 'success', ...over }) as ForgeExecutionResult;

/** Runs that ended, the latest first. */
const ended = (count: number, named = 'ended'): ForgeExecutionResult[] =>
  Array.from({ length: count }, (_, at) => run(`${named}-${at}`));

const ids = (runs: readonly ForgeExecutionResult[]): string[] => runs.map(({ forgeId }) => forgeId);

const cancelled = { status: 'partial', cancelled: true, journalId: 'j-1' } as const;

describe('the runs the history of clones keeps', () => {
  it('keeps the latest twenty that ended, and lets the others go', () => {
    const { kept, dropped } = historyKept(ended(ENDED_RUNS_KEPT + 2));

    expect(kept).toHaveLength(ENDED_RUNS_KEPT);
    expect(ids(dropped)).toEqual(['ended-20', 'ended-21']);
  });

  it.each([
    ['cancelled', cancelled],
    ['failed', { status: 'failure', journalId: 'j-1' }],
    ['its window closed on', { status: 'partial', interrupted: true, journalId: 'j-1' }],
    [
      'its journal stopped, past the bound',
      {
        status: 'partial',
        remapInJournal: true,
        journalId: 'j-1',
        errors: [journalRefusedNote(new ForgeJournalRefusedError('ENOSPC'))],
      },
    ],
  ] as Array<[string, Partial<ForgeExecutionResult>]>)(
    'keeps past them a run %s, to be taken up where it stopped',
    (_how, over) => {
      const { kept, dropped } = historyKept([...ended(25), run('stopped', over)]);

      expect(ids(kept).at(-1)).toBe('stopped');
      expect(kept).toHaveLength(ENDED_RUNS_KEPT + 1);
      expect(dropped).toHaveLength(5);
    },
  );

  it('keeps with it the runs it took up, and lets go one that was taken up', () => {
    const { kept } = historyKept([
      ...ended(20),
      run('second', { ...cancelled, retryOf: 'first', resumed: true }),
      run('first', cancelled),
    ]);
    expect(ids(kept).slice(20)).toEqual(['second', 'first']);

    // Taken up and gone through, neither waits any more.
    const through = historyKept([
      ...ended(20),
      run('second', { ...cancelled, cancelled: undefined, status: 'success' }),
      run('first', cancelled),
    ]);
    expect(ids(through.dropped)).toEqual(['second', 'first']);
  });

  it('lets go one whose records were removed, one with no journal, and one past the bound that ended', () => {
    const undo = { removedAt: '2026-01-05T09:00:00.000Z' } as ForgeExecutionResult['undo'];
    const past = [
      run('removed', { ...cancelled, undo }),
      run('unjournaled', { status: 'failure' }),
      run('large', { status: 'partial', remapInJournal: true, journalId: 'j-2' }),
    ];

    expect(ids(historyKept([...ended(20), ...past]).dropped)).toEqual(ids(past));
  });

  it('keeps twenty that wait at most, the latest', () => {
    const waiting = Array.from({ length: STOPPED_RUNS_KEPT + 1 }, (_, at) =>
      run(`stopped-${at}`, { ...cancelled, journalId: `j-${at}` }),
    );
    expect(ids(historyKept([...ended(20), ...waiting]).dropped)).toEqual(['stopped-20']);
  });
});
