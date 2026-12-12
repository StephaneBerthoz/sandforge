import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeSweepListing, ForgeSweepResult } from '@sandforge/shared';
import { SWEEP_TRAIL_MS, type SweepInput } from '../src/modules/forge/ForgeRunSweep.js';
import {
  callAfterSweep,
  callsAfterSweep,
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

  it('run on to now, of a run whose file names a job no line of it answers, ended or not', () => {
    // Processed once it was closed, a job may write at any time after its
    // line: no price of its time bounds when.
    const job = { objectApiName: 'Task', rows: 250, at: CALL.at, job: '750000000000001AAA' };
    const now = () => AT + 3_600_000;
    const cut = { firstWrittenAt: '2026-10-14T08:00:01.000Z', lastWriteAt: CALL.at, jobs: [job] };
    expect(callWrites(cut, serverTime, now)).toEqual({
      at: '2026-10-14T08:00:01.000Z',
      lastAt: new Date(now()).toISOString(),
      serverTime,
    });
    expect(
      callWrites({ ...cut, end: { at: CALL.at, status: 'failure' as const } }, serverTime, now)
        ?.lastAt,
    ).toBe(new Date(now()).toISOString());
    // The price of a job's time is what it is never settled before.
    expect(jobSpanMs(250)).toBeGreaterThan(Math.ceil((250 / 60) * 1000));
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

  it('looks at the object of each job no line of the run’s file answers', async () => {
    const clock = orgClock();
    const input = await sweepInputOfRun(
      {
        runId: 'run-job',
        created,
        jobs: [{ objectApiName: 'Task', rows: 250, at: CALL.at, job: '750000000000001AAA' }],
      } as never,
      clock,
      removal,
      async () => built,
    );

    expect(input).toEqual({ ...built, calledObjects: ['Task'] });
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

describe('settling a Bulk API job the org could not be asked about', () => {
  const JOB = '750000000000001AAA';
  /** A job of 250 tasks that went at the account's date, read back in error. */
  const job = {
    job: JOB,
    objectApiName: 'Task',
    rows: 250,
    at: '2026-10-14T08:00:04.000Z',
    read: { state: 'unread' as const, reason: 'NOT_FOUND: The requested resource does not exist' },
    answered: false,
  };
  const run = {
    runId: 'run-job',
    created: [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }],
    firstWrittenAt: '2026-10-14T08:00:01.000Z',
    lastWrittenAt: '2026-10-14T08:00:04.000Z',
  };
  /** The org's clock, level with this machine's, read as the sweep listed at `listedAt`. */
  const clockAt = (listedAt: number) => ({
    ahead: () => 0,
    readAt: () => listedAt,
    recordsDated: async () => ({
      first: '2026-10-14T08:00:03.000Z',
      last: '2026-10-14T08:00:03.000Z',
    }),
  });
  /** An hour after the job went: well past the time it is priced to end. */
  const LATER = Date.parse(job.at) + 3_600_000;
  let dir: string;
  let file: string;
  const said: string[] = [];
  const input = (over: Record<string, unknown> = {}) => ({
    store: { settleInFlight: async () => true, pathOf: () => file },
    run,
    call: undefined,
    jobs: [job],
    listing: listing(Date.parse(job.at) - 5_000, LATER + 1_000),
    clock: clockAt(LATER),
    by: 'sweep-list' as const,
    say: (line: string) => said.push(line),
    now: () => new Date(LATER),
    ...over,
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'settle-job-'));
    file = join(dir, 'run-job.ndjson');
    writeFileSync(file, `${JSON.stringify({ run: { runId: 'run-job' } })}\n`);
    said.length = 0;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('settles it once a listing up to the org’s clock found nothing of its object, the mark naming who settled it', async () => {
    const { jobs } = await callsAfterSweep(input());

    expect(jobs).toEqual([{ ...job, answered: true, settled: 'sweep-list' }]);
    expect(said).toEqual([
      `  Bulk API job ${JOB} of 250 Task row(s), not read back, is settled: this listing looked ` +
        "at Task from before the job went to the org's clock, and found nothing of it there; the " +
        "run's file names the job no more",
    ]);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(JSON.parse(lines.at(-1) ?? '')).toEqual({
      object: 'Task',
      created: [],
      at: job.at,
      job: JOB,
      readBack: true,
      settledBy: 'sweep-list',
      settledAt: new Date(LATER).toISOString(),
    });
  });

  it('never settles a job before the time it is priced to end, and says from when to list again', async () => {
    // Read in error ten seconds after it went, a job still queued.
    const listedAt = Date.parse(job.at) + 10_000;
    const ends = Date.parse(job.at) + jobSpanMs(250) + SWEEP_TRAIL_MS;
    const before = readFileSync(file, 'utf8');

    const { jobs } = await callsAfterSweep(
      input({
        clock: clockAt(listedAt),
        listing: listing(Date.parse(job.at) - 5_000, listedAt + 60_000),
      }),
    );

    expect(jobs).toEqual([job]);
    expect(said[0]).toBe(
      `  Bulk API job ${JOB} of 250 Task row(s), not read back, stays named: it may still be ` +
        `running: it is priced to end by ${new Date(ends).toISOString().slice(11, 16)} UTC on ` +
        "the org's clock; --sweep-list again from then",
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('keeps naming it when the window stops short of the org’s clock as the sweep listed', async () => {
    const { jobs } = await callsAfterSweep(
      input({ listing: listing(Date.parse(job.at) - 5_000, Date.parse(job.at) + 600_000) }),
    );

    expect(jobs).toEqual([job]);
    expect(said[0]).toContain(
      "stays named: the sweep's window does not reach the org's clock as the sweep listed",
    );
  });

  it('keeps naming it when the listing found records of its object, with what takes them', async () => {
    const found = listing(Date.parse(job.at) - 5_000, LATER + 1_000, {
      found: [
        {
          objectApiName: 'Task',
          count: 2,
          names: [],
          classes: { made: 0, madeOver: 0, late: 0, untied: 2 },
        },
      ],
    });

    const { jobs } = await callsAfterSweep(input({ listing: found }));

    expect(jobs).toEqual([job]);
    expect(said[0]).toContain('stays named: 2 Task record(s)');
    expect(said[0]).toContain('2 tied to nothing, which --sweep-untied takes');
  });

  it('keeps naming it, after a sweep, when its object was past the bound a sweep takes, or not read', async () => {
    // A job of 25,000 contacts: the listing found 10,000 and the bound, and
    // the sweep that followed swept none of them and counted nothing left.
    const pastBound = listing(Date.parse(job.at) - 5_000, LATER + 1_000, {
      found: [{ objectApiName: 'Task', count: 10_000, names: [], overBound: true }],
    });
    const swept: ForgeSweepResult = { status: 'success', objects: [], unread: [], handWork: [] };

    const { jobs } = await callsAfterSweep(
      input({ listing: pastBound, sweep: swept, by: 'sweep' }),
    );
    const unread = await callsAfterSweep(
      input({
        sweep: { ...swept, unread: [{ objectApiName: 'Task', reason: 'QUERY_TIMEOUT' }] },
        by: 'sweep',
      }),
    );

    expect(jobs).toEqual([job]);
    expect(unread.jobs).toEqual([job]);
    expect(said).toEqual([
      `  Bulk API job ${JOB} of 250 Task row(s), not read back, stays named: 10000 Task ` +
        "record(s) or more the run's user created in its window, past what a sweep takes of " +
        'one object: none of them is swept, and what is left there is to check and delete by hand',
      `  Bulk API job ${JOB} of 250 Task row(s), not read back, stays named: the sweep could ` +
        'not read Task: what is left there is to check by hand',
    ]);
  });

  it('keeps naming it when the sweep was refused', async () => {
    const refused: ForgeSweepResult = { status: 'refused', objects: [], unread: [], handWork: [] };

    const { jobs } = await callsAfterSweep(input({ sweep: refused, by: 'sweep' }));

    expect(jobs).toEqual([job]);
    expect(said[0]).toContain('stays named: the sweep did not go through');
  });

  it('says the mark could not be kept when the run’s file is gone, the job named again next time', async () => {
    rmSync(file);

    const { jobs } = await callsAfterSweep(input());

    expect(jobs).toEqual([job]);
    expect(said[0]).toContain(
      "but the run's file could not take the mark: the next removal names the job again",
    );
  });

  it('leaves a job read open or running to its next read', async () => {
    const running = { ...job, read: { state: 'running' as const } };

    const { jobs } = await callsAfterSweep(input({ jobs: [running] }));

    expect(jobs).toEqual([running]);
    expect(said).toEqual([]);
  });
});
