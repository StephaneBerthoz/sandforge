import { describe, it, expect, vi } from 'vitest';
import type { ForgeExecutionResult } from '@sandforge/shared';

import {
  rowsPerhapsWritten,
  runToRetry,
  withoutRowsSettled,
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

  it('is refused with what the search of the lost calls refused it with', async () => {
    const refused = { refused: 'DEV could not be read' };
    expect(
      await runToRetry('last', 'tgt', sources([run()], { lookForLostCalls: async () => refused })),
    ).toEqual(refused);
  });

  it.each([
    ['another org', { targetOrgId: 'other' }, 'wrote to another org'],
    ['no ids', { idRemapTable: undefined }, 'kept no record of what it wrote'],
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
      'its query chose',
    ],
  ] as Array<[string, Partial<ForgeExecutionResult>, string]>)(
    'is refused for a run with %s',
    async (_why, over, words) => {
      const base = await runToRetry('last', 'tgt', sources([run(over)]));
      expect('refused' in base && base.refused).toContain(words);
    },
  );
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
