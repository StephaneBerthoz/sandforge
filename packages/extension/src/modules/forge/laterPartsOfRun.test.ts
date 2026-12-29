import { describe, expect, it, vi } from 'vitest';
import type { ForgeExecutionResult } from '@sandforge/shared';

import { laterPartsReader, type RunsKnown } from './laterPartsOfRun.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const at = (time: string): string => `2026-10-01T${time}.000Z`;
const TARGET_ORG = 'tgt-org';
const JOURNAL = 'run-cut';

/** A part of the history that took `run-cut` up, as `more` says it. */
const resumed = (more: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult => ({
  forgeId: 'run-resumed',
  status: 'success',
  graph: {
    nodes: [],
    edges: [],
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  },
  duration: 3_000,
  timestamp: at('10:02:03'),
  idRemapCount: 2,
  idRemapTable: { [id('00K', 1)]: id('00K', 901) },
  idRemapExisting: [id('00K', 1)],
  idRemapCreated: [],
  targetOrgId: TARGET_ORG,
  writtenBetween: { first: at('10:02:01'), last: at('10:02:03') },
  retryOf: JOURNAL,
  resumed: true,
  ...more,
});

/** The journal of the run, whose second part linked a role and filled a lookup of the first's opportunity. */
const LINES = [
  { run: { journalId: JOURNAL, targetOrgId: '00D000000000002AAA', startedAt: at('10:00:00') } },
  { part: { n: 0, startedAt: at('10:00:00') } },
  ['c', id('006', 1), id('006', 901), 'Opportunity'],
  { part: { n: 1, startedAt: at('10:02:00') } },
  ['x', '1.1', 'Quote', at('10:02:02'), ['Name'], [[id('0Q0', 1), 'f']], []],
  ['e', id('00K', 1), id('00K', 901), 'OpportunityContactRole'],
  ['p', id('006', 901), 'SyncedQuoteId'],
].map((line) => JSON.stringify(line));

/** The journals there are, and how often their lines were read. */
function journals(present: readonly string[] = [JOURNAL], lines: readonly string[] = LINES) {
  const linesAt = vi.fn(async function* (): AsyncGenerator<string> {
    yield* lines;
  });
  const journal: RunsKnown['journal'] = {
    present: async (ids) => new Set(ids.filter((journalId) => present.includes(journalId))),
    pathOf: (journalId) => `/runs/${journalId}.ndjson`,
    linesAt,
  };
  return { journal, linesAt };
}

const known = (history: ForgeExecutionResult[], journal?: RunsKnown['journal']): RunsKnown => ({
  history,
  plans: [],
  targetOrgId: TARGET_ORG,
  ...(journal ? { journal } : {}),
});

describe('laterPartsReader', () => {
  it('reads a part from its history entry, where that holds it, and opens no journal', async () => {
    const { journal, linesAt } = journals();
    const entry = resumed({
      wroteToEarlierParts: [id('006', 901)],
      journalId: JOURNAL,
      journalPart: 1,
    });

    expect(await laterPartsReader(known([entry], journal), vi.fn())(JOURNAL)).toEqual([
      {
        span: { runStartedAt: new Date(at('10:02:01')), runEndedAt: new Date(at('10:02:03')) },
        wrote: [id('006', 901)],
        linked: [id('00K', 901)],
      },
    ]);
    expect(linesAt).not.toHaveBeenCalled();
  });

  /** Past the bound of ids the history keeps, an entry keeps its counts alone. */
  const inJournal = (more: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
    resumed({
      idRemapTable: {},
      idRemapExisting: [],
      remapInJournal: true,
      journalId: JOURNAL,
      journalPart: 1,
      ...more,
    });

  it('reads one whose ids are in its journal from there, once whatever the runs asked of', async () => {
    const { journal, linesAt } = journals();
    const laterOf = laterPartsReader(known([inJournal()], journal), vi.fn());

    const later = {
      span: { runStartedAt: new Date(at('10:02:01')), runEndedAt: new Date(at('10:02:03')) },
      wrote: [id('006', 901)],
      linked: [id('00K', 901)],
    };
    expect(await laterOf(JOURNAL)).toEqual([later]);
    expect(await laterOf(JOURNAL)).toEqual([later]);
    expect(await laterOf('run-resumed')).toEqual([]);
    expect(linesAt).toHaveBeenCalledTimes(1);
  });

  it('dates by its journal one a closed window stopped, whose entry is recorded as of when it began', async () => {
    const { journal } = journals();
    const entry = resumed({
      interrupted: true,
      status: 'partial',
      duration: 0,
      timestamp: at('10:02:00'),
      writtenBetween: undefined,
      journalId: JOURNAL,
      journalPart: 1,
    });

    expect(await laterPartsReader(known([entry], journal), vi.fn())(JOURNAL)).toMatchObject([
      { span: { runRecordedAt: new Date(at('10:02:02')), runDurationMs: 2_000 } },
    ]);
  });

  it('leaves out one whose ids are in a journal that is gone, or that cannot be read, which it says', async () => {
    const gone = journals([]);
    expect(await laterPartsReader(known([inJournal()], gone.journal), vi.fn())(JOURNAL)).toEqual(
      [],
    );
    expect(gone.linesAt).not.toHaveBeenCalled();

    const { journal } = journals();
    const unread = new Error('EACCES');
    const onUnread = vi.fn();
    const shut: RunsKnown['journal'] = {
      ...(journal as NonNullable<RunsKnown['journal']>),
      present: () => Promise.reject(unread),
    };
    expect(await laterPartsReader(known([inJournal()], shut), onUnread)(JOURNAL)).toEqual([]);
    expect(onUnread).toHaveBeenCalledExactlyOnceWith(unread);
  });

  /** A retry of `run-cut` past the bound of ids, in a journal of its own. */
  const retryInJournal = (more: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
    inJournal({
      forgeId: 'run-retry',
      resumed: undefined,
      journalId: 'run-retry',
      journalPart: 0,
      ...more,
    });

  it('reads a retry as a part that took the run up, by its entry, or by its journal past the bound of ids', async () => {
    const stamped = [
      { id: id('801', 901), from: at('10:00:03'), by: id('005', 1), to: at('10:02:02') },
    ];
    const retry = resumed({ forgeId: 'run-retry', resumed: undefined, stampedAtResume: stamped });

    expect(await laterPartsReader(known([retry]), vi.fn())(JOURNAL)).toEqual([
      expect.objectContaining({ linked: [id('00K', 901)], stamped, apart: true }),
    ]);

    // Its own journal, whose first part it is: what it linked to is read all the same.
    const kept = [
      ['m', id('005', 1)],
      ['m', '1', [[id('006', 901), at('10:00:03'), id('005', 1)]], at('10:02:01')],
      ['l', '1', [[id('006', 901), at('10:02:02')]]],
    ].map((line) => JSON.stringify(line));
    const { journal } = journals(['run-retry'], [LINES[0], ...LINES.slice(3), ...kept]);
    expect(await laterPartsReader(known([retryInJournal()], journal), vi.fn())(JOURNAL)).toEqual([
      expect.objectContaining({
        linked: [id('00K', 901)],
        wrote: [id('006', 901)],
        stamped: [
          { id: id('006', 901), from: at('10:00:03'), by: id('005', 1), to: at('10:02:02') },
        ],
        apart: true,
      }),
    ]);
  });

  it('names nothing a retry wrote to when it kept no date of it: the hours before it are not told from its writes', async () => {
    // Its user could not be read as it began, or it is of a version before.
    const undated = resumed({
      forgeId: 'run-retry',
      resumed: undefined,
      wroteToEarlierParts: [id('006', 901)],
    });
    const byItsEntry = await laterPartsReader(known([undated]), vi.fn())(JOURNAL);
    expect(byItsEntry).toMatchObject([{ linked: [id('00K', 901)], apart: true }]);
    expect(byItsEntry[0]).not.toHaveProperty('wrote');

    const { journal } = journals(['run-retry'], [LINES[0], ...LINES.slice(3)]);
    const read = await laterPartsReader(known([retryInJournal()], journal), vi.fn())(JOURNAL);
    expect(read).toMatchObject([{ linked: [id('00K', 901)], apart: true }]);
    expect(read[0]).not.toHaveProperty('wrote');
  });

  it('reads the resume of a retry apart from the run retried, and as going on with the retry', async () => {
    const retry = resumed({ forgeId: 'run-retry', resumed: undefined });
    const itsResume = resumed({
      forgeId: 'run-retry-2',
      retryOf: 'run-retry',
      wroteToEarlierParts: [id('006', 901)],
    });
    const laterOf = laterPartsReader(known([itsResume, retry]), vi.fn());

    const ofTheRun = await laterOf(JOURNAL);
    expect(ofTheRun.map(({ apart }) => apart)).toEqual([true, true]);
    expect(ofTheRun[0]).not.toHaveProperty('wrote');
    const ofTheRetry = await laterOf('run-retry');
    expect(ofTheRetry).toMatchObject([{ wrote: [id('006', 901)] }]);
    expect(ofTheRetry[0]).not.toHaveProperty('apart');
  });

  it.each([
    ['newest', (entries: ForgeExecutionResult[]) => entries],
    ['oldest', (entries: ForgeExecutionResult[]) => [...entries].reverse()],
  ])(
    'says what a retry cut and taken up linked to, whatever part of it is read first: the %s',
    async (_first, inOrder) => {
      const part = { part: { n: 1, startedAt: at('10:03:00') } };
      const after = ['x', '1.1', 'Task', at('10:03:01'), ['Subject'], [[id('00T', 1), 'f']], []];
      const { journal } = journals(
        ['run-retry'],
        [LINES[0], ...LINES.slice(3), JSON.stringify(part), JSON.stringify(after)],
      );
      const itsResume = retryInJournal({
        forgeId: 'run-retry-2',
        retryOf: 'run-retry',
        resumed: true,
        journalPart: 1,
      });

      const later = await laterPartsReader(
        known(inOrder([itsResume, retryInJournal()]), journal),
        vi.fn(),
      )(JOURNAL);
      expect(later.flatMap(({ linked = [] }) => linked)).toEqual([id('00K', 901)]);
    },
  );

  it('follows a resume of a resume, through the plan of a part the history dropped, and none of another org', async () => {
    const third = resumed({
      forgeId: 'run-3',
      retryOf: 'run-2',
      wroteToEarlierParts: [id('006', 901)],
    });
    const elsewhere = resumed({ forgeId: 'run-4', targetOrgId: 'other-org' });

    const through = async (plan: RunsKnown['plans'][number]) =>
      laterPartsReader({ ...known([third, elsewhere]), plans: [plan] }, vi.fn())(JOURNAL);

    const later = await through({ forgeId: 'run-2', retryOf: JOURNAL, resumed: true });
    expect(later).toHaveLength(1);
    expect(later[0]?.wrote).toEqual([id('006', 901)]);
    // A plan of a version before does not say it: it may be of a retry.
    const untold = await through({ forgeId: 'run-2', retryOf: JOURNAL });
    expect(untold).toMatchObject([{ linked: [id('00K', 901)], apart: true }]);
    expect(untold[0]).not.toHaveProperty('wrote');
  });
});
