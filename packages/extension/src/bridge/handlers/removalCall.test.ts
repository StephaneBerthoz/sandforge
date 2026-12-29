import { describe, expect, it, vi } from 'vitest';
import type { SyncRunKept } from '../../modules/sync/SyncRunCreations.js';
import { orgClock } from '../../modules/sync/inFlightCall.js';
import {
  PANEL_OPTION_WORDS,
  brokeOf,
  callNamedWords,
  callOfRemoval,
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
