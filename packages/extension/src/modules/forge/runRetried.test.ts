import { describe, it, expect } from 'vitest';

import {
  leftBeforeTheRetry,
  leftByTheLine,
  lineOfRuns,
  removedInItsLine,
  whatTheLineLeft,
  type RunInItsLine,
} from './runRetried.js';

const run = (over: Partial<RunInItsLine>): RunInItsLine => ({ status: 'partial', ...over });

describe('the line of a run', () => {
  const history = [
    { forgeId: 'third', retryOf: 'second' },
    { forgeId: 'second', retryOf: 'first' },
    { forgeId: 'first' },
    { forgeId: 'orphan', retryOf: 'dropped' },
    { forgeId: 'loop', retryOf: 'loop' },
  ];
  const line = (forgeId: string) =>
    lineOfRuns(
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

    expect(removedInItsLine(removed[0], removed)?.forgeId).toBe('first');
    expect(removedInItsLine(history[0], history)).toBeUndefined();
  });
});

describe('what the line of a run retried left in the target', () => {
  it('tells the records it only linked to from the ones it wrote', () => {
    const left = whatTheLineLeft([
      run({ idRemapTable: { a: 'A', b: 'B', c: 'C' }, idRemapExisting: ['b'] }),
    ]);

    expect(left).toEqual({ linkedOnly: ['b'], lookupsFilledIn: true });
  });

  it('takes for its own what a run before it wrote, which a retry lists among the existing', () => {
    const first = run({ idRemapTable: { a: 'A', b: 'B' }, idRemapExisting: ['b'] });
    const second = run({
      idRemapTable: { a: 'A', b: 'B', c: 'C' },
      idRemapExisting: ['a', 'b'],
    });

    expect(whatTheLineLeft([second, first]).linkedOnly).toEqual(['b']);
  });

  it('says when the line first wrote, by the target, whichever of its runs did', () => {
    const wrote = (first: string): Partial<RunInItsLine> => ({
      writtenBetween: { first, last: first },
    });
    const line = [
      run(wrote('2026-11-02T10:00:00.000+0000')),
      undefined,
      run({}),
      run(wrote('2026-11-01T10:00:00.000+0000')),
    ];

    expect(whatTheLineLeft(line).wroteFrom).toBe('2026-11-01T10:00:00.000+0000');
    expect(whatTheLineLeft([run({})])).not.toHaveProperty('wroteFrom');
  });

  it('names, by object, the records the runs of the line created, and none they linked to', () => {
    const [ONE, TWO, THREE] = [1, 2, 3].map((n) => `80100000000090${n}AAA`);
    const first = run({
      idRemapTable: { a: ONE, b: TWO },
      idRemapExisting: ['b'],
      idRemapCreated: [{ objectApiName: 'Order', sourceIds: ['a'] }],
    });
    const second = run({
      idRemapTable: { a: ONE, b: TWO, c: THREE },
      idRemapExisting: ['a', 'b'],
      idRemapCreated: [{ objectApiName: 'Order', sourceIds: ['c'] }],
    });

    expect(whatTheLineLeft([second, first]).created).toEqual([
      { objectApiName: 'Order', ids: [THREE] },
      { objectApiName: 'Order', ids: [ONE] },
    ]);
  });

  it('leaves as it is a record no run known to it wrote', () => {
    const second = run({ idRemapTable: { a: 'A', c: 'C' }, idRemapExisting: ['a'] });

    expect(whatTheLineLeft([second, undefined])).toEqual({
      linkedOnly: ['a'],
      lookupsFilledIn: false,
      lineCut: true,
    });
    // Every record known to be its own, a run gone before it leaves nothing to say.
    expect(whatTheLineLeft([run({ idRemapTable: { c: 'C' } }), undefined])).toEqual({
      lookupsFilledIn: false,
    });
  });

  it.each<[string, Partial<RunInItsLine>]>([
    ['was cancelled', { cancelled: true }],
    ['was cut by a closed window', { interrupted: true }],
    ['failed', { status: 'failure' }],
    [
      'was refused some by the second pass',
      {
        errors: [
          {
            objectApiName: '__pass2__',
            stage: 'insert',
            failedCount: 1,
            attemptedCount: 3,
            samples: [],
          },
        ],
      },
    ],
    [
      'left some empty for a lookup filter',
      {
        lookupsLeftEmptyByFilter: [
          { objectApiName: 'Contact', field: 'AccountId', records: 1, recordIds: ['003'] },
        ],
      },
    ],
    [
      'never had the answer of a call, the rows it found in the target since included',
      { mayHaveBeenWritten: [] },
    ],
  ])('has the lookups read back of a run that %s', (_what, over) => {
    expect(whatTheLineLeft([run(over)]).lookupsFilledIn).toBe(false);
  });

  it('goes by the part that took a stopped run up, which gave what it owed', () => {
    const stopped = run({ cancelled: true });

    expect(whatTheLineLeft([run({ resumed: true }), stopped]).lookupsFilledIn).toBe(true);
    // Retried instead, what it owed was given by nobody.
    expect(whatTheLineLeft([run({}), stopped]).lookupsFilledIn).toBe(false);
  });
});

describe('a line whose ids are read apart', () => {
  const ids: Record<string, RunInItsLine> = {
    retry: run({ idRemapTable: { a: 'A', b: 'B' }, idRemapExisting: ['a', 'b'] }),
    first: run({ idRemapTable: { a: 'A', b: 'B' }, idRemapExisting: ['b'] }),
  };
  const history = [
    { forgeId: 'part-two', retryOf: 'retry', resumed: true as const },
    { forgeId: 'retry', retryOf: 'first' },
    { forgeId: 'first' },
  ];
  const idsOf = async ({ forgeId }: { forgeId: string }) =>
    ids[forgeId] ? { entry: ids[forgeId] } : { gone: 'its journal is gone' };

  it('takes a run whose ids are gone for one the history no longer holds', async () => {
    const line = [history[1], { forgeId: 'gone' }];

    expect(await leftByTheLine(line, idsOf)).toEqual({
      linkedOnly: ['a', 'b'],
      lookupsFilledIn: false,
      lineCut: true,
    });
  });

  it('tells a retry taken up where it stopped what the runs before it left', async () => {
    expect(await leftBeforeTheRetry('part-two', history, idsOf)).toEqual({
      linkedOnly: ['b'],
      lookupsFilledIn: true,
    });
    // A run that retried none has nothing to be told.
    expect(await leftBeforeTheRetry('first', history, idsOf)).toBeUndefined();
  });
});
