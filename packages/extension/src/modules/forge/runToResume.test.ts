import { describe, expect, it } from 'vitest';
import type { ForgeExecutionResult } from '@sandforge/shared';

import type { ForgeRunJournal, ForgeRunJournalRead } from './ForgeRunJournal.js';
import { runToResume, type ResumeSources } from './runToResume.js';

type Head = NonNullable<Awaited<ReturnType<ForgeRunJournal['head']>>>;

const run = (over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult => ({
  forgeId: 'cut',
  status: 'partial',
  cancelled: true,
  graph: { nodes: [], edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
  duration: 1,
  timestamp: '2026-01-02T00:00:00.000Z',
  idRemapCount: 1,
  idRemapTable: { a: 'A' },
  targetOrgId: 'tgt',
  journalId: 'j1',
  ...over,
});

const SETUP = { sourceOrgId: 'src', startedWith: { graph: {}, config: {} } };

const HEAD = {
  journalId: 'j1',
  targetOrgId: 'tgt',
  startedAt: '2026-01-01T23:00:00.000Z',
  resume: SETUP,
} as unknown as Head;

const sources = (
  history: ForgeExecutionResult[],
  {
    head = HEAD,
    end = { status: 'cancelled', forgeId: 'cut' },
    ...over
  }: Partial<ResumeSources> & {
    head?: Head | null;
    end?: ForgeRunJournalRead['lastEnd'] | null;
  } = {},
): ResumeSources => ({
  history,
  journal: { lastEnd: async () => end ?? undefined, head: async () => head ?? undefined },
  busy: () => undefined,
  ...over,
});

const UNDO = {
  removedAt: '2026-01-03T00:00:00.000Z',
  deleted: 1,
  alreadyGone: 0,
  kept: 0,
  refused: 0,
};

describe('what a run is taken up from', () => {
  it('is its entry, and what its journal says of how it was set up and ended', async () => {
    expect(await runToResume('cut', sources([run()]))).toEqual({
      entry: run(),
      journalId: 'j1',
      head: SETUP,
      startedAt: HEAD.startedAt,
      targetOrgId: 'tgt',
      end: { status: 'cancelled', forgeId: 'cut' },
    });
  });

  it.each([
    ['cancelled', true],
    ['failure', true],
    ['interrupted', true],
    ['success', false],
  ] as const)('goes for a part that ended %s: %s', async (status, goes) => {
    const base = await runToResume('cut', sources([run()], { end: { status, forgeId: 'cut' } }));
    expect('refused' in base).toBe(!goes);
    if (!goes) expect(base).toMatchObject({ code: 'RESUME_ENDED', targetOrgId: 'tgt' });
  });

  it.each([
    ['one no journal was kept of', run({ journalId: undefined }), {}, 'kept no journal'],
    [
      'one whose journal is gone',
      run(),
      { head: null, end: null },
      'is no longer on this machine, or does not read as one',
    ],
    ['one whose journal says no end', run(), { end: null }, 'does not say how its last part ended'],
    [
      'one whose journal says no setup',
      run(),
      { head: { ...HEAD, resume: undefined } as Head },
      'does not say how it was set up',
    ],
    [
      'one set up in a way this version does not read',
      run(),
      { head: { ...HEAD, resume: undefined, setupUnread: 'config.depth: a number' } as Head },
      'in a way this version cannot read (config.depth: a number)',
    ],
  ] as Array<[string, ForgeExecutionResult, Parameters<typeof sources>[1], string]>)(
    'sends %s to the retry of its failures first',
    async (_which, entry, over, says) => {
      const base = await runToResume('cut', sources([entry], over));
      expect(base).toMatchObject({ code: 'RESUME_UNAVAILABLE', targetOrgId: 'tgt' });
      const refused = 'refused' in base ? base.refused : '';
      expect(refused).toContain(says);
      expect(refused).toContain('run its failures again from its line in Forge → History');
    },
  );

  it('waits for the run that writes its journal, named', async () => {
    const writing = {
      by: 'commandLine' as const,
      since: '2026-01-02T00:00:00.000Z',
      pid: 4242,
      host: 'elsewhere',
    };
    expect(
      await runToResume(
        'cut',
        sources([run()], { busy: () => ({ said: 'A run writes it.', writing }) }),
      ),
    ).toEqual({ code: 'RUN_WRITING', refused: 'A run writes it.', targetOrgId: 'tgt', writing });
  });

  it('is refused for a run the history dropped, and one whose records were deleted', async () => {
    expect(await runToResume('cut', sources([]))).toMatchObject({ code: 'RUN_NOT_IN_HISTORY' });
    expect(await runToResume('cut', sources([run({ undo: UNDO })]))).toMatchObject({
      code: 'RESUME_REMOVED',
      refused: expect.stringContaining('The records this run created were deleted on 2026-01-03'),
    });
    const part = run({ forgeId: 'last', retryOf: 'cut' });
    expect(
      await runToResume(
        'last',
        sources([part, run({ undo: UNDO })], { end: { status: 'failure', forgeId: 'last' } }),
      ),
    ).toMatchObject({
      code: 'RESUME_REMOVED',
      refused: expect.stringContaining('The records a part of this run created'),
    });
  });

  it('is refused for a run a rewind took back since, and goes when it took back the retry of it alone', async () => {
    const taken =
      (forgeId: string): ResumeSources['rewoundIn'] =>
      async () =>
      (of) =>
        of.forgeId === forgeId ? { whole: true, at: '2026-01-04T00:00:00.000Z' } : undefined;
    expect(await runToResume('cut', sources([run()], { rewoundIn: taken('cut') }))).toMatchObject({
      code: 'RESUME_REMOVED',
      refused: expect.stringContaining('were rewound on 2026-01-04T00:00:00.000Z'),
    });
    const since = run({
      forgeId: 'since',
      retryOf: 'cut',
      timestamp: '2026-01-03T00:00:00.000Z',
    });
    expect(
      await runToResume('cut', sources([since, run()], { rewoundIn: taken('since') })),
    ).not.toHaveProperty('refused');
  });

  /*
   * A resume that goes to its end takes the journal with it, and a retry
   * writes one of its own: the first read as a journal lost, the second as a
   * run to take up, which wrote again what the retry had written.
   */
  it('is refused for a run gone on with since, whatever its journal says', async () => {
    const since = run({
      forgeId: 'since',
      retryOf: 'cut',
      timestamp: '2026-01-03T00:00:00.000Z',
    });
    for (const over of [{}, { head: null, end: null }]) {
      expect(await runToResume('cut', sources([since, run()], over))).toMatchObject({
        code: 'RESUME_ENDED',
      });
    }
    expect(await runToResume('cut', sources([{ ...since, undo: UNDO }, run()]))).not.toHaveProperty(
      'refused',
    );
  });
});
