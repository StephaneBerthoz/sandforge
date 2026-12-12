import { describe, expect, it, vi } from 'vitest';
import type { ForgeSweepListing, ForgeSweepResult } from '@sandforge/shared';
import { SWEEP_TRAIL_MS, type SweepInput } from '../src/modules/forge/ForgeRunSweep.js';
import {
  callAfterSweep,
  callUncovered,
  callWrites,
  inFlightCallJson,
  inFlightCallLine,
  jobSpanMs,
  nothingToRemoveLines,
  orgClock,
  restCallUnderWay,
  runWrites,
  settleCoveredCall,
  sweepInputOfRun,
  type InFlightCall,
} from './inFlightCall.js';

const CALL: InFlightCall = { objectApiName: 'Contact', rows: 3, at: '2026-10-14T08:00:06.000Z' };
const AT = Date.parse(CALL.at);
const LISTING = '--sweep-list';

/** An ISO date, to the second, as a sweep's window says it. */
const second = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A listing that looked at `looked` from `from` to `to`, epoch milliseconds on the org's clock. */
function listing(
  from: number,
  to: number,
  extra: Partial<ForgeSweepListing> = {},
): ForgeSweepListing {
  return {
    looked: ['Account', 'Contact', 'Task'],
    found: [],
    unread: [],
    handWork: [],
    window: { from: second(from), to: second(to) },
    ...extra,
  };
}

describe('the REST call a run stopped during', () => {
  it('is the call under way of a run with no end that no job id names', () => {
    expect(restCallUnderWay({ inFlight: { ...CALL } })).toEqual(CALL);
    // A Bulk API job is read back by its id, and a run that ended named its calls' answers.
    expect(restCallUnderWay({ inFlight: { ...CALL, job: '750000000000001AAA' } })).toBeUndefined();
    expect(
      restCallUnderWay({ inFlight: { ...CALL }, end: { at: CALL.at, status: 'failure' } }),
    ).toBeUndefined();
    expect(restCallUnderWay({})).toBeUndefined();
  });

  it('says what the call may have left and what shows it, and gives it under one key', () => {
    expect(inFlightCallLine(CALL, 'TGT', LISTING)).toBe(
      '  the run stopped during a call of 3 Contact row(s): those TGT took are not in its ' +
        "file, and stay; --sweep-list shows what the run's user created in the run's window",
    );
    expect(inFlightCallJson({ ...CALL, job: undefined } as InFlightCall)).toEqual({
      inFlightCall: CALL,
    });
    expect(inFlightCallJson(undefined)).toEqual({});
    // From the command that settled it, which wrote to the run's file.
    expect(inFlightCallJson({ ...CALL, settled: true, by: 'sweep' })).toEqual({
      inFlightCall: { ...CALL, settled: true, by: 'sweep' },
    });
  });

  it('never says the run created nothing when it stopped during a call', () => {
    expect(nothingToRemoveLines(undefined, undefined, 'TGT', LISTING)).toEqual([
      'The run created nothing: there is nothing of it to remove.',
    ]);
    expect(nothingToRemoveLines('2026-10-14T09:00:00.000Z', undefined, 'TGT', LISTING)).toEqual([
      'what the run created was removed already, on 2026-10-14T09:00:00.000Z',
    ]);
    expect(nothingToRemoveLines(undefined, CALL, 'TGT', LISTING)).toEqual([
      "The run's file names nothing it created: there is nothing of it to remove from the file.",
      inFlightCallLine(CALL, 'TGT', LISTING),
    ]);
    expect(nothingToRemoveLines('2026-10-14T09:00:00.000Z', CALL, 'TGT', LISTING)).toEqual([
      'what the run created was removed already, on 2026-10-14T09:00:00.000Z',
      inFlightCallLine(CALL, 'TGT', LISTING),
    ]);
  });
});

describe('the org’s clock, as a sweep’s window is moved onto it', () => {
  it('keeps how far the org stood ahead of this machine when it was read, and nothing before', async () => {
    let now = 1_000_000;
    const clock = orgClock(() => now);
    const read = clock.of(async () => {
      now += 200;
      return new Date(now + 5_000).toISOString();
    });

    expect(clock.ahead()).toBeUndefined();
    await read();

    // Read halfway through the call: 1 000 100 on this machine, 1 005 200 on the org.
    expect(clock.ahead()).toBe(5_100);
  });

  it('keeps nothing of an answer that is no date, nor of a call that failed', async () => {
    const clock = orgClock(() => 0);
    await clock.of(async () => 'not a date')();
    await expect(
      clock.of(async () => {
        throw new Error('unreachable');
      })(),
    ).rejects.toThrow('unreachable');

    expect(clock.ahead()).toBeUndefined();
  });
});

describe('the writes a sweep of a run is dated by', () => {
  const serverTime = vi.fn(async () => CALL.at);

  it('run from its first write to its last, the call it stopped during among them', () => {
    expect(
      callWrites({ firstWrittenAt: '2026-10-14T08:00:01.000Z', lastWriteAt: CALL.at }, serverTime),
    ).toEqual({ at: '2026-10-14T08:00:01.000Z', lastAt: CALL.at, serverTime });
  });

  it('stop at the last the run made itself, never at an answer a removal read back since', () => {
    // Read back days later, a job's answer carried the window to the removal's hour.
    const run = {
      firstWrittenAt: '2026-10-14T08:00:01.000Z',
      lastWriteAt: '2026-10-16T09:00:00.000Z',
      lastOwnWriteAt: CALL.at,
    };
    expect(callWrites(run, serverTime)?.lastAt).toBe(CALL.at);
    expect(runWrites(run, serverTime)?.lastAt).toBe(CALL.at);
  });

  it('are none, for a run cut short, of a run that ended, whose records date it, nor of one its file dates no write of', () => {
    const ended = {
      end: { at: CALL.at, status: 'success' as const },
      firstWrittenAt: CALL.at,
      lastWriteAt: CALL.at,
    };
    expect(callWrites(ended, serverTime)).toBeUndefined();
    // A Sync run is dated by its writes whether it ended or not.
    expect(runWrites(ended, serverTime)).toEqual({ at: CALL.at, lastAt: CALL.at, serverTime });
    expect(callWrites({}, serverTime)).toBeUndefined();
  });

  it('run on, of a run whose file names a job no line of it answers, ended or not, to the end the job would have had', () => {
    // Processed once it was closed, a job writes after its line: 250 rows at
    // 60 a second, and the wait, as a gate prices a job.
    const job = { objectApiName: 'Task', rows: 250, at: CALL.at, job: '750000000000001AAA' };
    const end = new Date(Date.parse(CALL.at) + jobSpanMs(250)).toISOString();
    expect(jobSpanMs(250)).toBeGreaterThan(Math.ceil((250 / 60) * 1000));
    const cut = { firstWrittenAt: '2026-10-14T08:00:01.000Z', lastWriteAt: CALL.at, jobs: [job] };
    expect(callWrites(cut, serverTime)).toEqual({
      at: '2026-10-14T08:00:01.000Z',
      lastAt: end,
      serverTime,
    });
    expect(
      callWrites({ ...cut, end: { at: CALL.at, status: 'failure' as const } }, serverTime)?.lastAt,
    ).toBe(end);
  });
});

describe('what a sweep of a run that stopped during a call is told', () => {
  const created = [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }];
  const built: SweepInput = {
    writtenBetween: { first: CALL.at, last: CALL.at },
    created,
    remap: new Set<string>(),
    automation: { creates: [] },
    ties: {},
  };
  const removal = {
    serverTime: vi.fn(async () => new Date(AT + 3_000).toISOString()),
    queryDeleted: vi.fn(async () => ({
      records: [{ Id: '001000000000001AAA', CreatedDate: '2026-10-14T08:00:03.000Z' }],
    })),
  };

  it('looks at the call’s object, and dates the run’s records once asked, through the clock it built with', async () => {
    const clock = orgClock();
    const input = await sweepInputOfRun(
      { runId: 'run-cut', inFlight: { ...CALL }, created } as never,
      clock,
      removal,
      async (serverTime) => {
        await serverTime();
        return built;
      },
    );

    expect(input).toEqual({ ...built, calledObjects: ['Contact'] });
    expect(clock.ahead()).toBeDefined();
    expect(removal.queryDeleted).not.toHaveBeenCalled();
    expect(await clock.recordsDated()).toEqual({
      first: '2026-10-14T08:00:03.000Z',
      last: '2026-10-14T08:00:03.000Z',
    });
  });

  it('is what was built, of a run that stopped during no call', async () => {
    const clock = orgClock();
    const input = await sweepInputOfRun(
      { runId: 'run-ended', created } as never,
      clock,
      removal,
      async () => built,
    );

    expect(input).toBe(built);
    expect(await clock.recordsDated()).toBeUndefined();
  });
});

describe('whether a sweep’s listing looked through the call’s window', () => {
  const ahead = 2_000;

  it('did, from before the call to a minute after it went, on the call’s object', () => {
    expect(
      callUncovered(listing(AT + ahead - 5_000, AT + ahead + SWEEP_TRAIL_MS), CALL, ahead),
    ).toBeUndefined();
    // Spelled as the org spells the object.
    expect(
      callUncovered(
        listing(AT + ahead - 5_000, AT + ahead + SWEEP_TRAIL_MS, { looked: ['contact'] }),
        CALL,
        ahead,
      ),
    ).toBeUndefined();
  });

  it('did not when its window stops short of a minute after the call, or begins after it', () => {
    expect(callUncovered(listing(AT + ahead - 5_000, AT + ahead + 30_000), CALL, ahead)).toContain(
      "the sweep's window does not reach a minute past the call",
    );
    expect(
      callUncovered(listing(AT + ahead + 5_000, AT + ahead + SWEEP_TRAIL_MS), CALL, ahead),
    ).toContain("the sweep's window does not reach a minute past the call");
  });

  it('did not when the org’s clock was not read: the call’s date is this machine’s', () => {
    expect(callUncovered(listing(AT - 5_000, AT + SWEEP_TRAIL_MS), CALL, undefined)).toContain(
      "the org's clock could not be read",
    );
  });

  it('did not when it never looked at the call’s object, or could not read it', () => {
    const window = [AT + ahead - 5_000, AT + ahead + SWEEP_TRAIL_MS] as const;
    const unseen =
      'the sweep did not look at Contact: what the call left there is to check by hand';
    expect(callUncovered(listing(...window, { looked: ['Account'] }), CALL, ahead)).toBe(unseen);
    expect(
      callUncovered(
        listing(...window, { unread: [{ objectApiName: 'Contact', reason: 'refused' }] }),
        CALL,
        ahead,
      ),
    ).toBe(unseen);
    expect(callUncovered(listing(...window, { notLooked: ['Contact'] }), CALL, ahead)).toBe(unseen);
  });

  it('did not when the sweep was refused, or read nothing', () => {
    expect(
      callUncovered(
        listing(AT + ahead - 5_000, AT + ahead + SWEEP_TRAIL_MS, { refusal: 'no user' }),
        CALL,
        ahead,
      ),
    ).toBe('the sweep was refused');
    expect(callUncovered(undefined, CALL, ahead)).toBe('the sweep read nothing');
    expect(callUncovered({ looked: [], found: [], unread: [], handWork: [] }, CALL, ahead)).toBe(
      'the sweep was refused',
    );
  });
});

describe('settling the call once a sweep looked through its window', () => {
  const covering = listing(AT - 5_000, AT + SWEEP_TRAIL_MS);
  const now = () => new Date('2026-10-14T09:00:00.000Z');
  /** A run that wrote one account, dated as its file dates it, then stopped during `CALL`. */
  const run = {
    runId: 'run-cut',
    created: [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }],
    firstWrittenAt: '2026-10-14T08:00:01.000Z',
    lastWrittenAt: '2026-10-14T08:00:04.000Z',
  };
  /** The org's clock `ahead` of this machine's, which dated the run's account `createdAt`. */
  const clockAt = (ahead: number | undefined, createdAt = '2026-10-14T08:00:03.000Z') => ({
    ahead: () => ahead,
    recordsDated: async () => ({ first: createdAt, last: createdAt }),
  });
  const base = { run, call: CALL, listing: covering, clock: clockAt(0), now };

  it('writes the mark to the run’s file and says it, nothing of the call’s object left in its window', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };

    const settled = await settleCoveredCall({ ...base, store, by: 'sweep-list' });

    expect(store.settleInFlight).toHaveBeenCalledWith(
      'run-cut',
      CALL,
      'sweep-list',
      '2026-10-14T09:00:00.000Z',
    );
    expect(settled).toEqual({
      settled: true,
      line:
        '  the call of 3 Contact row(s) the run stopped during is settled: this listing looked ' +
        "at Contact through the call's window, and found nothing of it there; the run's file " +
        'names the call no more',
    });
  });

  it('names a sweep as the sweep, which left nothing of the call’s object', async () => {
    const sweep: ForgeSweepResult = { status: 'success', objects: [], unread: [], handWork: [] };
    const settled = await settleCoveredCall({
      ...base,
      store: { settleInFlight: async () => true },
      sweep,
      by: 'sweep',
    });

    expect(settled.line).toContain('is settled: this sweep looked at Contact');
    expect(settled.line).toContain('and left nothing of it there');
  });

  it('keeps naming a call whose listing found records of its object, with what takes them, hand work by hand', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };
    const found: ForgeSweepListing = {
      ...covering,
      found: [
        {
          objectApiName: 'Contact',
          count: 4,
          names: [],
          classes: { made: 2, madeOver: 0, late: 1, untied: 1 },
        },
        // Another object's records are not the call's.
        { objectApiName: 'Task', count: 9, names: [] },
      ],
      handWork: [{ objectApiName: 'Contact', count: 150 }],
    };

    const settled = await settleCoveredCall({ ...base, store, listing: found, by: 'sweep-list' });

    expect(store.settleInFlight).not.toHaveBeenCalled();
    expect(settled).toEqual({
      settled: false,
      line:
        '  the call of 3 Contact row(s) the run stopped during stays named: 154 Contact ' +
        "record(s) the run's user created in its window are still in the org — 2 tied to the " +
        'run, which --sweep takes; 1 made late, which --sweep-late takes; 1 tied to nothing, ' +
        'which --sweep-untied takes unless hand work is seen; 150 as hand work, which no sweep ' +
        'takes: to delete by hand; --sweep-list lists them',
    });
  });

  it('keeps naming a call a sweep left records of: what it kept, what it was not asked for, and hand work', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };
    const sweep: ForgeSweepResult = {
      status: 'partial',
      objects: [
        {
          objectApiName: 'Contact',
          found: 3,
          deleted: 1,
          alreadyGone: 0,
          keptChanged: 1,
          refused: 1,
          reasons: [],
        },
      ],
      unread: [],
      handWork: [{ objectApiName: 'Contact', count: 2 }],
      left: [
        {
          class: 'late',
          objects: [{ objectApiName: 'Contact', count: 1 }],
          option: '--sweep-late',
        },
      ],
    };

    const settled = await settleCoveredCall({ ...base, store, sweep, by: 'sweep' });

    expect(store.settleInFlight).not.toHaveBeenCalled();
    expect(settled.line).toBe(
      '  the call of 3 Contact row(s) the run stopped during stays named: 5 Contact record(s) ' +
        "the run's user created in its window are still in the org — 1 made late, which " +
        '--sweep-late takes; 2 as hand work, which no sweep takes: to delete by hand; 2 the ' +
        'sweep kept or the org refused; --sweep-list lists them',
    );
  });

  it('keeps naming the call when the sweep was refused or stopped', async () => {
    for (const status of ['refused', 'cancelled'] as const) {
      const settled = await settleCoveredCall({
        ...base,
        store: { settleInFlight: async () => true },
        sweep: { status, objects: [], unread: [], handWork: [] },
        by: 'sweep',
      });
      expect(settled.line).toContain('stays named: the sweep did not go through');
    }
  });

  it('writes nothing and says why the call stays named, when the listing did not cover it', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };

    const settled = await settleCoveredCall({
      ...base,
      store,
      clock: clockAt(undefined),
      by: 'sweep-list',
    });

    expect(store.settleInFlight).not.toHaveBeenCalled();
    expect(settled).toEqual({
      settled: false,
      line:
        '  the call of 3 Contact row(s) the run stopped during stays named: ' +
        "the org's clock could not be read, and the call's date is this machine's",
    });
  });

  it('keeps naming the call when the org’s clock stands apart from where it dated the run’s records', async () => {
    // The org dated the account three seconds after the run's first call
    // went, the clock then two seconds ahead at most; read ten minutes ahead
    // now, the call would be set ten minutes off.
    const store = { settleInFlight: vi.fn(async () => true) };

    const apart = await settleCoveredCall({
      ...base,
      store,
      listing: listing(AT + 600_000 - 5_000, AT + 600_000 + SWEEP_TRAIL_MS),
      clock: clockAt(600_000),
      by: 'sweep-list',
    });

    expect(store.settleInFlight).not.toHaveBeenCalled();
    expect(apart.line).toBe(
      "  the call of 3 Contact row(s) the run stopped during stays named: the org's clock " +
        "stands 596s from where it stood as the run wrote, by how it dated the run's records: " +
        'the call cannot be placed in the window',
    );
    // Undated, the run's records check nothing, and settle nothing.
    const undated = await settleCoveredCall({
      ...base,
      store,
      clock: { ahead: () => 0, recordsDated: async () => undefined },
      by: 'sweep-list',
    });
    expect(undated.line).toContain(
      "stays named: the run's records could not be dated, to check the org's clock",
    );
    expect(store.settleInFlight).not.toHaveBeenCalled();
  });

  it('checks no clock of a run that created nothing', async () => {
    const settled = await settleCoveredCall({
      ...base,
      run: { runId: 'run-cut', created: [] },
      store: { settleInFlight: async () => true },
      clock: { ahead: () => 600_000, recordsDated: async () => undefined },
      listing: listing(AT + 600_000 - 5_000, AT + 600_000 + SWEEP_TRAIL_MS),
      by: 'sweep-list',
    });

    expect(settled.settled).toBe(true);
  });

  it('says the mark could not be kept, the call named again by the next removal', async () => {
    const failing = {
      settleInFlight: vi.fn(async () => {
        throw new Error('EACCES');
      }),
    };
    const gone = { settleInFlight: vi.fn(async () => false) };

    for (const store of [failing, gone]) {
      const settled = await settleCoveredCall({ ...base, store, by: 'sweep-list' });
      expect(settled.settled).toBe(false);
      expect(settled.line).toContain(
        "the run's file could not take the mark: the next removal names the call again",
      );
    }
  });

  it('gives a removal the call settled, or named still, saying either', async () => {
    const said: string[] = [];
    const say = (line: string): void => {
      said.push(line);
    };
    const store = { settleInFlight: async () => true };

    expect(await callAfterSweep({ ...base, store, by: 'sweep-list', say })).toEqual({
      ...CALL,
      settled: true,
      by: 'sweep-list',
    });
    expect(
      await callAfterSweep({ ...base, store, listing: undefined, by: 'sweep-list', say }),
    ).toEqual(CALL);
    // Taken back from its summary, which names no call: nothing to settle, nothing said.
    expect(await callAfterSweep({ ...base, store: undefined, by: 'sweep-list', say })).toEqual(
      CALL,
    );
    expect(said).toEqual([
      expect.stringContaining('is settled'),
      expect.stringContaining('stays named: the sweep read nothing'),
    ]);
  });
});
