import { describe, expect, it, vi } from 'vitest';
import type { SyncRunKept } from '../../modules/sync/SyncRunCreations.js';
import { orgClock } from '../../modules/sync/inFlightCall.js';
import {
  PANEL_OPTION_WORDS,
  brokeOf,
  callNamedWords,
  callOfRemoval,
  idsGivenBy,
  listedCallOf,
  nothingLeftRefusal,
  uncheckedOf,
} from './removalCall.js';

const CALL = { objectApiName: 'Contact', rows: 3, at: '2026-09-20T10:02:05.000Z' };

/** A run killed during its first call: nothing of it in its file but the call. */
const RUN = {
  runId: 'run-1',
  configId: 'cfg',
  configName: 'cfg',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-dev',
  startedAt: '2026-09-20T10:01:50.000Z',
  created: [],
  inFlight: CALL,
} as unknown as SyncRunKept;

describe('the call a page removal names', () => {
  it('names a call by how it was left: under way as the run stopped, or broken once out', () => {
    expect(callNamedWords(CALL, 'The')).toBe('The call of 3 Contact row(s) the run stopped during');
    expect(callNamedWords({ ...CALL, broke: true })).toBe(
      'the call of 3 Contact row(s) that broke once it was out',
    );
    expect(brokeOf({ broke: true })).toEqual({ broke: true });
    expect(brokeOf({})).toEqual({});
  });

  it('names the options of a sweep by what the page shows, never a flag', () => {
    expect(PANEL_OPTION_WORDS('--sweep-untied')).toBe(
      "the removal's sweep with its box for what is tied to nothing ticked",
    );
    expect(PANEL_OPTION_WORDS('--other')).toBe('--other');
  });

  it('gives the card the date and the run’s file of a call no sweep can check, and nothing without the file', () => {
    const unchecked = { ...CALL, unchecked: 'runGone' as const };
    expect(uncheckedOf(unchecked, '/runs/run-1.ndjson')).toEqual({
      unchecked: { at: CALL.at, runFile: '/runs/run-1.ndjson', why: 'runGone' },
    });
    expect(uncheckedOf(unchecked, undefined)).toEqual({});
    expect(uncheckedOf(CALL, '/runs/run-1.ndjson')).toEqual({});
  });

  it('gives the confirmation why the list could not read what the call left, and nothing of it once settled', () => {
    const why = { code: 'unread' as const, said: 'QUERY_TIMEOUT' };
    expect(listedCallOf(CALL, why, '/runs/run-1.ndjson')).toEqual({
      objectApiName: 'Contact',
      rows: 3,
      settled: false,
      why,
    });
    expect(listedCallOf({ ...CALL, settled: true }, why, undefined)).toEqual({
      objectApiName: 'Contact',
      rows: 3,
      settled: true,
    });
    expect(
      listedCallOf(
        { ...CALL, broke: true, unchecked: 'handWork' },
        { code: 'windowShort' },
        '/runs/run-1.ndjson',
      ),
    ).toEqual({
      objectApiName: 'Contact',
      rows: 3,
      settled: false,
      broke: true,
      unchecked: { at: CALL.at, runFile: '/runs/run-1.ndjson', why: 'handWork' },
    });
  });

  it('gives the run’s file with a refusal of Production Guard alone, for the Ids its lines give', () => {
    const store = { pathOf: (runId: string) => `/runs/${runId}.ndjson` };
    const run = { runId: 'run-1' };

    expect(idsGivenBy({ code: 'GUARD_BLOCKED' }, run, store)).toEqual({
      runFile: '/runs/run-1.ndjson',
    });
    expect(idsGivenBy({ code: 'RUNNING' }, run, store)).toEqual({});
    expect(idsGivenBy({ code: 'GUARD_BLOCKED' }, run, undefined)).toEqual({});
  });

  it('leaves the call named, unswept, when no sweep looked through its window, and says it in the log', async () => {
    const log = vi.fn();
    const said = await callOfRemoval({
      store: { settleInFlight: vi.fn() },
      run: RUN,
      call: CALL,
      sweeping: undefined,
      swept: undefined,
      clock: orgClock(),
      runFile: '/runs/run-1.ndjson',
      log,
    });

    expect(said).toEqual({
      objectApiName: 'Contact',
      rows: 3,
      settled: false,
      said: '',
      unswept: true,
    });
    expect(log.mock.calls[0]?.[0]).toContain('no sweep looked through its window');
  });

  it('keeps the call named, with the line that says why, when the sweep read nothing', async () => {
    const settleInFlight = vi.fn(async () => true);
    const said = await callOfRemoval({
      store: { settleInFlight },
      run: RUN,
      call: CALL,
      sweeping: { listing: undefined },
      swept: undefined,
      clock: orgClock(),
      runFile: '/runs/run-1.ndjson',
      log: vi.fn(),
    });

    expect(said).toMatchObject({ objectApiName: 'Contact', rows: 3, settled: false });
    expect(said?.said).toContain('stays named: the sweep read nothing');
    // What the page words in its language: the line is the log's.
    expect(said?.why).toEqual({ code: 'notRead' });
    expect(settleInFlight).not.toHaveBeenCalled();
  });

  it('names nothing of a run that stopped during no call', async () => {
    expect(
      await callOfRemoval({
        store: undefined,
        run: RUN,
        call: undefined,
        sweeping: undefined,
        swept: undefined,
        clock: orgClock(),
        runFile: undefined,
        log: vi.fn(),
      }),
    ).toBeUndefined();
  });
});

describe('why a run nothing of which is left is refused a removal', () => {
  const NOTHING = { ...RUN, inFlight: undefined } as SyncRunKept;
  /** What the org said of the jobs of the run: none was asked about. */
  const NONE: ReadonlyMap<string, string> = new Map();

  it('says a run that created nothing, and names nothing beside it', () => {
    expect(nothingLeftRefusal(NOTHING, NONE)).toEqual({
      code: 'NOTHING_TO_REMOVE',
      message: 'This run created nothing to delete.',
      facts: {},
    });
  });

  it('names the call it stopped during, which a sweep settles', () => {
    const refused = nothingLeftRefusal(RUN, NONE);

    expect(refused.code).toBe('NOTHING_TO_REMOVE');
    expect(refused.message).toContain('stays named: run the removal again with the sweep ticked');
    expect(refused.facts).toEqual({ call: { objectApiName: 'Contact', rows: 3 } });
  });

  it('dates what a removal took, or gave back when it took nothing', () => {
    const at = '2026-09-21T08:00:00.000Z';
    const removedBy = (removal: object): SyncRunKept =>
      ({ ...NOTHING, removal }) as unknown as SyncRunKept;

    expect(nothingLeftRefusal(removedBy({ undo: { removedAt: at } }), NONE)).toEqual({
      code: 'ALREADY_REMOVED',
      message: `What this run created was deleted already, on ${at}.`,
      facts: { removedAt: at },
    });
    expect(nothingLeftRefusal(removedBy({ restoredAt: at }), NONE).facts).toEqual({
      removedAt: at,
    });
  });

  it('names the calls settled at the person’s word, whose records no file names', () => {
    const accepted = [
      { objectApiName: 'Contact', at: CALL.at, settledAt: '2026-09-20T11:30:00.000Z' },
    ];
    const refused = nothingLeftRefusal(
      { ...NOTHING, callsAccepted: accepted } as SyncRunKept,
      NONE,
    );

    expect(refused.message).toContain("This run's file names nothing it created to delete.");
    expect(refused.facts).toEqual({ accepted });
  });

  it('waits for a Bulk API job of the run that has not ended, whatever else went', () => {
    const job = { job: '750000000000001AAA', objectApiName: 'Contact', rows: 2100 };
    const refused = nothingLeftRefusal(
      {
        ...NOTHING,
        jobs: [{ ...job, at: CALL.at }],
        removal: { undo: { removedAt: CALL.at } },
      } as unknown as SyncRunKept,
      new Map([[job.job, 'running']]),
    );

    expect(refused.code).toBe('JOB_UNDERWAY');
    expect(refused.facts).toEqual({
      jobsRunning: [{ jobId: job.job, objectApiName: 'Contact', rows: 2100 }],
    });
  });

  it('names beside the rest a job the org did not answer for, and never says created nothing of it', () => {
    const job = { job: '750000000000002AAA', objectApiName: 'Case', rows: 12 };
    const refused = nothingLeftRefusal(
      { ...RUN, jobs: [{ ...job, at: CALL.at }] } as unknown as SyncRunKept,
      new Map([[job.job, 'unread']]),
    );

    expect(refused.message).toMatch(
      /^This run's file names nothing it created to delete\. .*stays named.* could not be read back/,
    );
    expect(refused.facts).toEqual({
      call: { objectApiName: 'Contact', rows: 3 },
      jobsUnread: [{ jobId: job.job, objectApiName: 'Case', rows: 12 }],
    });
  });
});
