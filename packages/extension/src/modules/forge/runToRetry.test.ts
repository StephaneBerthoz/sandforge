import { describe, it, expect, vi } from 'vitest';
import type { ForgeExecutionResult } from '@sandforge/shared';

import {
  rowsPerhapsWritten,
  runToRetry,
  withoutRowsSettled,
  type LostCallsLookedFor,
  type RetrySources,
} from './runToRetry.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const run = (over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult => ({
  forgeId: 'last',
  status: 'partial',
  graph: { nodes: [], edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
  duration: 1,
  timestamp: '2026-01-02T00:00:00.000Z',
  idRemapCount: 1,
  idRemapTable: { a: 'A' },
  targetOrgId: 'tgt',
  ...over,
});

const sources = (
  history: ForgeExecutionResult[],
  over: Partial<RetrySources> = {},
): RetrySources => ({
  history,
  withIdsOf: async (entry) => ({ entry }),
  lookForLostCalls: async (entry) => ({ entry }),
  ...over,
});

describe('what a retry is built on', () => {
  it('hands the ids the run wrote, and asks nothing of a run whose every call was answered', async () => {
    expect(await runToRetry('last', 'tgt', sources([run()]))).toEqual({
      written: { a: 'A' },
      left: { lookupsFilledIn: true },
    });
  });

  it('hands every row the run left, from its journal while it is kept when its entry names the first of many', async () => {
    const named = [{ objectApiName: 'Case', sourceIds: ['b'] }];
    const cut = [{ ...named[0], more: 1 }];
    const whole = [{ objectApiName: 'Case', sourceIds: ['b', 'c'] }];
    const read = vi.fn(async () => ({ rowsLeft: whole }) as never);
    const leftBy = async (rowsLeft: ForgeExecutionResult['rowsLeft'], journalId?: string) => {
      const entry = run({ rowsLeft, ...(journalId === undefined ? {} : { journalId }) });
      const base = await runToRetry('last', 'tgt', sources([entry], { journal: { read } }));
      return 'left' in base ? base.left.rowsLeft : base;
    };

    expect(await leftBy(named, 'j1')).toEqual(named);
    expect(read).not.toHaveBeenCalled();
    expect(await leftBy(cut, 'j1')).toEqual(whole);
    // Gone with the run that ended, the entry says how many it does not name.
    expect(await leftBy(cut)).toEqual(cut);
    read.mockRejectedValueOnce(new Error('EACCES'));
    expect(await leftBy(cut, 'j1')).toEqual(cut);
  });

  it('reads the ids once the lost calls were looked for, so that the rows found are among them', async () => {
    const base = await runToRetry(
      'last',
      'tgt',
      sources([run({ mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: ['b'] }] })], {
        lookForLostCalls: async (entry) => ({
          entry: { ...entry, idRemapTable: { a: 'A', b: 'B' }, mayHaveBeenWritten: [] },
        }),
      }),
    );

    expect(base).toEqual({ written: { a: 'A', b: 'B' }, left: { lookupsFilledIn: false } });
  });

  it('names the key to put back when the rows of those calls could not be told without it', async () => {
    const base = await runToRetry(
      'last',
      'tgt',
      sources([run({ mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: ['b'] }] })], {
        lookForLostCalls: async (entry) => ({
          entry,
          reconciled: {
            calls: 1,
            found: [],
            notFound: [],
            uncertain: [{ objectApiName: 'Contact', rows: 1 }],
            unread: [],
            lookedFor: new Set(['b']),
            keyMissing: '/runs/j1.key.json',
          },
        }),
      }),
    );

    expect(base).toMatchObject({
      perhapsWritten: {
        rows: [{ objectApiName: 'Contact', rows: 1 }],
        keyMissing: '/runs/j1.key.json',
      },
    });
  });

  it.each([
    ['a target that did not answer', {}, 'RETRY_TARGET_UNREAD'],
    [
      'a call the target may still run',
      {
        callsRunning: [{ objectApiName: 'Contact', rows: 1, until: '2026-01-02T00:10:00.000Z' }],
      },
      'RETRY_TOO_SOON',
    ],
    [
      'a run that still writes',
      {
        writing: {
          by: 'commandLine',
          since: '2026-01-02T00:00:00.000Z',
          pid: 4242,
          host: 'elsewhere',
        },
      },
      'RUN_WRITING',
    ],
    ['a disk that refused the result', { code: 'JOURNAL_UNAVAILABLE' }, 'JOURNAL_UNAVAILABLE'],
  ] as Array<[string, Record<string, unknown>, string]>)(
    'is refused for %s with what names it, under its own code',
    async (_why, names, code) => {
      const refused = { refused: 'DEV could not be read', ...names };
      const lookForLostCalls = async (): Promise<LostCallsLookedFor> => refused;
      expect(await runToRetry('last', 'tgt', sources([run()], { lookForLostCalls }))).toEqual({
        ...refused,
        code,
      });
    },
  );

  it.each([
    ['another org', { targetOrgId: 'other' }, 'RETRY_OTHER_ORG', 'wrote to another org'],
    [
      'no ids',
      { idRemapTable: undefined },
      'NOT_RECORDED',
      'run again, the clone writes its records a second time',
    ],
    [
      'its records deleted',
      {
        undo: {
          removedAt: '2026-01-03T00:00:00.000Z',
          deleted: 1,
          alreadyGone: 0,
          kept: 0,
          refused: 0,
        },
      },
      'RETRY_UNAVAILABLE',
      'were deleted on 2026-01-03T00:00:00.000Z',
    ],
    [
      'roots kept nowhere',
      {
        roots: {
          objectApiName: 'Account',
          from: 'query',
          cap: 2000,
          asked: 2,
          read: 2,
          gone: [],
          written: 1,
          linked: 0,
          failed: [],
          sha256: 'x',
          readAt: '2026-01-02T00:00:00.000Z',
        },
      },
      'RETRY_ROOTS_GONE',
      'its query chose',
    ],
  ] as Array<[string, Partial<ForgeExecutionResult>, string, string]>)(
    'is refused for a run with %s',
    async (_why, over, code, words) => {
      const base = await runToRetry('last', 'tgt', sources([run(over)]));
      expect(base).toEqual({ code, refused: expect.stringContaining(words) });
    },
  );

  it('is refused for a run the history dropped, and one whose ids went with its journal', async () => {
    expect(await runToRetry('last', 'tgt', sources([]))).toMatchObject({
      code: 'RUN_NOT_IN_HISTORY',
    });
    const withIdsOf = async () => ({ gone: 'its journal is gone' });
    expect(await runToRetry('last', 'tgt', sources([run()], { withIdsOf }))).toEqual({
      code: 'JOURNAL_GONE',
      refused: 'its journal is gone',
    });
  });

  it.each([
    ['target', 'RETRY_TARGET_CHANGED', 'Run the clone again from Review'],
    ['source', 'RETRY_SOURCE_CHANGED', 'Delete the records it created'],
  ] as const)(
    'is refused once its %s org is another, before the target is asked anything',
    async (which, code, words) => {
      const lookForLostCalls = vi.fn();
      const base = await runToRetry(
        'last',
        'tgt',
        sources([run()], { replacedSince: () => which, lookForLostCalls }),
      );
      expect(base).toEqual({ code, refused: expect.stringContaining(words) });
      expect(lookForLostCalls).not.toHaveBeenCalled();
    },
  );

  /*
   * Its first retry wrote the rows it failed. Retried from the first run once
   * more, as its line of the history offers, those rows went in twice.
   */
  it('is refused for a run retried since, and goes from the last one, or once that one was deleted', async () => {
    const last = run({
      forgeId: 'again',
      retryOf: 'last',
      timestamp: '2026-01-03T00:00:00.000Z',
      idRemapTable: { a: 'A', b: 'B' },
    });
    expect(await runToRetry('last', 'tgt', sources([last, run()]))).toEqual({
      code: 'RETRIED_SINCE',
      refused: expect.stringContaining('2026-01-03T00:00:00.000Z'),
    });
    expect(await runToRetry('again', 'tgt', sources([last, run()]))).toMatchObject({
      written: { a: 'A', b: 'B' },
    });
    const undo = {
      removedAt: '2026-01-04T00:00:00.000Z',
      deleted: 1,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };
    expect(await runToRetry('last', 'tgt', sources([{ ...last, undo }, run()]))).toMatchObject({
      written: { a: 'A' },
    });
  });

  describe('once a later run went on from it, and was taken back', () => {
    const later = run({
      forgeId: 'again',
      retryOf: 'last',
      timestamp: '2026-01-03T00:00:00.000Z',
      idRemapTable: { a: 'A', '003000000000002SRC': '003000000000002TGT' },
      idRemapCreated: [{ objectApiName: 'Contact', sourceIds: ['003000000000002SRC'] }],
      createdCount: 1,
    });
    /** The rewinds of the target, one of which took the later run back. */
    const rewound =
      (whole: boolean): RetrySources['rewoundIn'] =>
      async (orgId) =>
      ({ forgeId }) =>
        orgId === 'tgt' && forgeId === 'again'
          ? { whole, at: '2026-01-04T00:00:00.000Z' }
          : undefined;
    const undo = {
      removedAt: '2026-01-04T00:00:00.000Z',
      deleted: 1,
      alreadyGone: 0,
      kept: 1,
      refused: 0,
    };

    /*
     * The first run named the later one, whose records a rewind had deleted:
     * neither was retried, and the clone run again wrote it all twice.
     */
    it('goes from the first run when a rewind took the later one back, which is refused itself', async () => {
      const history = [later, run()];
      expect(
        await runToRetry('last', 'tgt', sources(history, { rewoundIn: rewound(true) })),
      ).toMatchObject({ written: { a: 'A' } });
      const refused = await runToRetry(
        'again',
        'tgt',
        sources(history, { rewoundIn: rewound(true) }),
      );
      expect(refused).toEqual({
        code: 'RETRY_UNAVAILABLE',
        refused: expect.stringContaining('were rewound on 2026-01-04T00:00:00.000Z'),
      });
      expect('refused' in refused && refused.refused).toContain(
        'Run the failures of an earlier run of this clone again, where Forge → History offers it',
      );
    });

    it.each([
      ['rewound in part', later, rewound(false)],
      ['deleted in part', { ...later, undo }, undefined],
    ] as const)(
      'asks for the rest of a later run %s to be deleted first',
      async (_how, since, of) => {
        const base = await runToRetry('last', 'tgt', sources([since, run()], { rewoundIn: of }));
        expect(base).toEqual({
          code: 'RETRIED_SINCE_DELETED',
          refused: expect.stringContaining('the run of 2026-01-03T00:00:00.000Z'),
        });
        expect('refused' in base && base.refused).toContain('Delete what is left of its records');
      },
    );
  });
});

describe('the rows a retry may write twice', () => {
  const lost = (objectApiName: string, ...sourceIds: string[]) => ({
    mayHaveBeenWritten: [{ objectApiName, sourceIds }],
  });

  it('are those no run of the line is known to have written since', () => {
    expect(
      rowsPerhapsWritten([lost('Contact', 'b', 'c'), undefined, lost('Contact', 'c', 'd')], {
        b: 'B',
      }),
    ).toEqual([{ objectApiName: 'Contact', rows: 2 }]);
  });

  it('are of the calls looked for only those the search could not tell', () => {
    expect(
      rowsPerhapsWritten(
        [lost('Contact', 'b', 'c'), lost('Case', 'k')],
        {},
        {
          lookedFor: new Set(['b', 'c']),
          uncertain: [{ objectApiName: 'Contact', rows: 1 }],
        },
      ),
    ).toEqual([
      { objectApiName: 'Contact', rows: 1 },
      { objectApiName: 'Case', rows: 1 },
    ]);
  });

  it('are settled once looked for, but for an object with some the search could not tell', () => {
    const entry = run({
      mayHaveBeenWritten: [
        { objectApiName: 'Contact', sourceIds: ['b', 'c'] },
        { objectApiName: 'Case', sourceIds: ['k'] },
        { objectApiName: 'Task', sourceIds: ['t'] },
      ],
    });

    const { mayHaveBeenWritten } = withoutRowsSettled(entry, {
      lookedFor: new Set(['b', 'c', 'k']),
      uncertain: [{ objectApiName: 'Case', rows: 1 }],
    });

    expect(mayHaveBeenWritten).toEqual([
      { objectApiName: 'Case', sourceIds: ['k'] },
      { objectApiName: 'Task', sourceIds: ['t'] },
    ]);
  });
});
