import { describe, expect, it } from 'vitest';

import { runsInItsLine } from './runs-in-its-line.js';

describe('runsInItsLine', () => {
  it('follows both ways the runs that tried another again, however they are listed', () => {
    const runs = [
      { forgeId: 'third', retryOf: 'second' },
      { forgeId: 'apart', retryOf: 'another' },
      { forgeId: 'second', retryOf: 'first' },
      { forgeId: 'first' },
    ];

    for (const forgeId of ['first', 'second', 'third']) {
      expect([...runsInItsLine(forgeId, runs, new Map()).inLine].sort()).toEqual([
        'first',
        'second',
        'third',
      ]);
    }
  });

  it('takes the runs written through one journal, and the parts that journal names', () => {
    const { inLine, journals } = runsInItsLine(
      'resumed',
      [
        { forgeId: 'resumed', journalId: 'J1' },
        { forgeId: 'cut', journalId: 'J1' },
        { forgeId: 'retried', retryOf: 'unlisted' },
        { forgeId: 'other', journalId: 'J2' },
      ],
      new Map([
        ['J1', ['cut', 'unlisted']],
        ['J2', ['other']],
      ]),
    );

    expect([...inLine].sort()).toEqual(['cut', 'resumed', 'retried', 'unlisted']);
    expect([...journals]).toEqual(['J1']);
  });

  it('is the run alone when nothing links it to another, listed or not', () => {
    expect(runsInItsLine('lone', [{ forgeId: 'other' }], new Map())).toEqual({
      inLine: new Set(['lone']),
      journals: new Set(),
    });
  });
});
