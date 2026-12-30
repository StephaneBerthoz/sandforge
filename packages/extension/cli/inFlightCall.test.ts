import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepOrgOf } from '../src/bridge/handlers/removalSweep.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { listSweep, sweepRunRecords } from '../src/modules/forge/ForgeRunSweep.js';
import { SEED_RUNS_DIR } from '../src/modules/seed/SeedRunCreations.js';
import { seedSweepInput } from '../src/modules/seed/seedRunSweep.js';
import { nodeSyncRunCreations, type SyncRunKept } from '../src/modules/sync/SyncRunCreations.js';
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { commandSweepTies, otherRunsOf, syncRunSpanOf } from './removal/sweepCli.js';
import { jobLines } from './jobLines.js';
import type { ForgeSweepListing, ForgeSweepResult } from '@sandforge/shared';
import { SWEEP_TRAIL_MS, type SweepInput } from '../src/modules/forge/ForgeRunSweep.js';
import {
  callAfterSweep,
  callUncovered,
  callWrites,
  inFlightCallJson,
  inFlightCallLine,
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

/** A listing that looked at `looked` from `from` to `to`, epoch milliseconds on the org's clock, read an hour later. */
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
    readAt: new Date(to + 3_600_000).toISOString(),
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
      'The run created nothing: there is nothing of it to delete.',
    ]);
    expect(nothingToRemoveLines('2026-10-14T09:00:00.000Z', undefined, 'TGT', LISTING)).toEqual([
      'what the run created was deleted already, on 2026-10-14T09:00:00.000Z',
    ]);
    expect(nothingToRemoveLines(undefined, CALL, 'TGT', LISTING)).toEqual([
      "The run's file names nothing it created: there is nothing of it to delete from the file.",
      inFlightCallLine(CALL, 'TGT', LISTING),
    ]);
    expect(nothingToRemoveLines('2026-10-14T09:00:00.000Z', CALL, 'TGT', LISTING)).toEqual([
      'what the run created was deleted already, on 2026-10-14T09:00:00.000Z',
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
    // Read as a user who holds View All Data.
    query: async () => ({ totalSize: 1, records: [{ PermissionsViewAllData: true }] }),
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

    expect(input).toEqual({
      ...built,
      calledObjects: ['Contact'],
      unansweredRows: [{ objectApiName: 'Contact', rows: CALL.rows }],
      calls: [{ objectApiName: 'Contact', at: CALL.at }],
    });
    expect(clock.ahead()).toBeDefined();
    expect(removal.queryDeleted).not.toHaveBeenCalled();
    expect(await clock.recordsDated()).toEqual({
      first: '2026-10-14T08:00:03.000Z',
      last: '2026-10-14T08:00:03.000Z',
    });
  });

  it('looks at the object of each job no line of the run’s file answers, in the run’s own window', async () => {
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

    expect(input).toEqual({
      ...built,
      calledObjects: ['Task'],
      unansweredRows: [{ objectApiName: 'Task', rows: 250 }],
    });
    // The window is the one built from the run's writes, untouched.
    expect(input.writtenBetween).toBe(built.writtenBetween);
  });

  it('dates no window by this machine’s clock for a run that created records none of which is left', async () => {
    // Dated by the run's writes alone, the window was set wrong by as much
    // as this machine's clock moved since the run, and a listing that found
    // nothing in it settled a call whose records were in the org.
    const input = await seedSweepInput(
      { queryDeleted: async () => ({ records: [] }) },
      created,
      { error: 'not read' },
      undefined,
      { at: CALL.at, lastAt: CALL.at, serverTime: async () => new Date().toISOString() },
      [],
      { ties: {} },
    );

    expect(input.writtenBetween).toBeUndefined();
  });

  it('reads the run’s records as gone, the sweep’s own read having found none, without reading them again', async () => {
    // Read again whole, a run of 5,000 records gone took twice its reads.
    const clock = orgClock();
    const queryDeleted = vi.fn(async () => ({ records: [] }));
    await sweepInputOfRun(
      { runId: 'run-cut', inFlight: { ...CALL }, created } as never,
      clock,
      { ...removal, queryDeleted },
      async () => ({ ...built, writtenBetween: undefined, createdReadWhole: true }),
    );

    expect(await clock.recordsDated()).toBeNull();
    expect(queryDeleted).not.toHaveBeenCalled();
  });

  it('reads as unread, never gone, the run’s records a stop cut the sweep’s own read of short, and offers no word', async () => {
    // Taken for a read that found nothing, a stop heard as the command line
    // read the run's records said nothing of the run was left, the records
    // all in the org, and named the word.
    const clock = orgClock();
    const queryDeleted = vi.fn(async () => ({ records: [] }));
    await sweepInputOfRun(
      { runId: 'run-cut', inFlight: { ...CALL }, created } as never,
      clock,
      { ...removal, queryDeleted },
      async () => ({ ...built, writtenBetween: undefined, createdReadWhole: false }),
    );

    expect(await clock.recordsDated()).toBeUndefined();
    expect(queryDeleted).not.toHaveBeenCalled();
    const named = await settleCoveredCall({
      store: { settleInFlight: vi.fn(async () => true) },
      run: { runId: 'run-cut', created },
      call: CALL,
      listing: undefined,
      clock,
      by: 'sweep',
    });
    expect(named.unchecked).toBeUndefined();
    expect(named.line).not.toContain('--accept-unread-call');
  });

  it('is stopped by the stop the input was built under, when given none: the command line’s', async () => {
    // Given its stop only as it built the input, the command line's dating
    // read on, unstopped, after a SIGHUP.
    const stop = new AbortController();
    const clock = orgClock();
    await sweepInputOfRun(
      { runId: 'run-cut', inFlight: { ...CALL }, created } as never,
      clock,
      {
        ...removal,
        queryDeleted: vi.fn(async () => {
          stop.abort();
          return { records: [] };
        }),
      },
      async () => ({ ...built, signal: stop.signal }),
    );

    expect(await clock.recordsDated()).toBeUndefined();
  });

  it('reads the lists between the first and the last only when those found none of the run’s records', async () => {
    const many = [
      {
        objectApiName: 'Account',
        ids: Array.from({ length: 1_000 }, (_, n) => `001${String(n).padStart(12, '0')}AAA`),
      },
    ];
    const clock = orgClock();
    const read: string[] = [];
    const queryDeleted = vi.fn(async (soql: string) => {
      read.push(soql);
      return { records: [] };
    });
    await sweepInputOfRun(
      { runId: 'run-cut', inFlight: { ...CALL }, created: many } as never,
      clock,
      { ...removal, queryDeleted },
      async () => built,
    );

    expect(await clock.recordsDated()).toBeNull();
    // Five lists of 200: the first and the last, then the three between, each once.
    expect(read).toHaveLength(5);
    expect(new Set(read).size).toBe(5);
  });

  it('reads the run’s records as gone, once none of them is left, and says the call’s window cannot be checked, naming the word that settles it', async () => {
    const clock = orgClock();
    await sweepInputOfRun(
      { runId: 'run-cut', inFlight: { ...CALL }, created } as never,
      clock,
      { ...removal, queryDeleted: vi.fn(async () => ({ records: [] })) },
      async () => built,
    );

    expect(await clock.recordsDated()).toBeNull();
    const named = await settleCoveredCall({
      store: { settleInFlight: vi.fn(async () => true) },
      run: { runId: 'run-cut', created },
      call: CALL,
      listing: undefined,
      clock,
      by: 'sweep-list',
    });
    expect(named).toMatchObject({ settled: false, unchecked: 'runGone' });
    expect(named.line).toContain(`--accept-unread-call Contact@${CALL.at}`);
  });

  it('reads as unread, not gone, the run’s records whose dating the signal cut short: the call stays named, and no word is offered', async () => {
    // Taken for gone, a stop during the read offered to settle at a word a
    // call whose records may be in the org.
    const stop = new AbortController();
    const clock = orgClock();
    await sweepInputOfRun(
      { runId: 'run-cut', inFlight: { ...CALL }, created } as never,
      clock,
      {
        ...removal,
        queryDeleted: vi.fn(async () => {
          stop.abort();
          return { records: [] };
        }),
      },
      async () => built,
      stop.signal,
    );

    expect(await clock.recordsDated()).toBeUndefined();
    const named = await settleCoveredCall({
      store: { settleInFlight: vi.fn(async () => true) },
      run: { runId: 'run-cut', created },
      call: CALL,
      listing: undefined,
      clock,
      by: 'sweep-list',
    });
    expect(named.settled).toBe(false);
    expect(named.unchecked).toBeUndefined();
    expect(named.line).not.toContain('--accept-unread-call');
  });

  it('settles nothing again, and says nothing, of a call already settled at the word', async () => {
    // Taken up again by the sweep the word came with, the call was said once
    // more and marked a second time.
    const settleInFlight = vi.fn(async () => true);
    const say = vi.fn();
    const settled: InFlightCall = { ...CALL, settled: true, by: 'accepted', unchecked: 'runGone' };

    const after = await callAfterSweep({
      store: { settleInFlight },
      run: { runId: 'run-cut', created, inFlight: { ...CALL } } as never,
      call: settled,
      listing: undefined,
      clock: orgClock(),
      by: 'sweep',
      say,
    });

    expect(after).toBe(settled);
    expect(settleInFlight).not.toHaveBeenCalled();
    expect(say).not.toHaveBeenCalled();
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
    expect(callUncovered(listing(AT + ahead - 5_000, AT + ahead + 30_000), CALL, ahead)).toEqual({
      why: { code: 'windowShort' },
      words: "the sweep's window does not reach a minute past the call",
    });
    expect(
      callUncovered(listing(AT + ahead + 5_000, AT + ahead + SWEEP_TRAIL_MS), CALL, ahead)?.words,
    ).toContain("the sweep's window does not reach a minute past the call");
  });

  it('did not when the org’s clock was not read: the call’s date is this machine’s', () => {
    expect(callUncovered(listing(AT - 5_000, AT + SWEEP_TRAIL_MS), CALL, undefined)).toEqual({
      why: { code: 'clockUnread' },
      words: "the org's clock could not be read, and the call's date is this machine's",
    });
  });

  it('did not when it never looked at the call’s object, nor ever will', () => {
    const window = [AT + ahead - 5_000, AT + ahead + SWEEP_TRAIL_MS] as const;
    const unseen = {
      why: { code: 'notLooked' },
      words: 'the sweep did not look at Contact',
    };
    expect(callUncovered(listing(...window, { looked: ['Account'] }), CALL, ahead)).toEqual(unseen);
    for (const code of ['noSuchObject', 'notQueryable', 'notDeletable', 'undated'] as const) {
      const unread = [{ objectApiName: 'Contact', reason: 'never', code }];
      expect(callUncovered(listing(...window, { unread }), CALL, ahead)).toEqual(unseen);
    }
    expect(callUncovered(listing(...window, { notLooked: ['Contact'] }), CALL, ahead)).toEqual(
      unseen,
    );
  });

  it('did not when the read of the call’s object failed, which another read may make', () => {
    const window = [AT + ahead - 5_000, AT + ahead + SWEEP_TRAIL_MS] as const;
    const reason = 'QUERY_TIMEOUT: too long';
    for (const entry of [{}, { code: 'flagUnread', field: 'IsDirect' } as const]) {
      const unread = [{ objectApiName: 'contact', reason, ...entry }];
      expect(callUncovered(listing(...window, { unread }), CALL, ahead)).toEqual({
        why: { code: 'unread', said: reason },
        words:
          `the sweep could not read Contact (${reason}), and what the call left there is not ` +
          'known: run the same command again; should the org refuse it each time, run it as a ' +
          'user who may read Contact',
      });
    }
    // Its records were read, a lookup of theirs was not: looked at.
    const tie = {
      objectApiName: 'Contact',
      reason,
      code: 'tieUnread',
      field: 'AccountId',
    } as const;
    expect(callUncovered(listing(...window, { unread: [tie] }), CALL, ahead)).toBeUndefined();
  });

  it('did not when the sweep was refused, or read nothing', () => {
    expect(
      callUncovered(
        listing(AT + ahead - 5_000, AT + ahead + SWEEP_TRAIL_MS, { refusal: 'no user' }),
        CALL,
        ahead,
      ),
    ).toEqual({ why: { code: 'refused' }, words: 'the sweep was refused' });
    expect(callUncovered(undefined, CALL, ahead)).toEqual({
      why: { code: 'notRead' },
      words: 'the sweep read nothing',
    });
    expect(
      callUncovered({ looked: [], found: [], unread: [], handWork: [] }, CALL, ahead),
    ).toMatchObject({
      why: { code: 'refused' },
    });
  });
});

describe('settling the call once a sweep looked through its window', () => {
  const covering = listing(AT - 5_000, AT + SWEEP_TRAIL_MS);
  const now = () => new Date('2026-10-14T09:00:00.000Z');
  /** When the org can no longer be running the call: the last date a record of it bears. */
  const CALL_ENDS = second(AT + 10 * 60_000);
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
    unseen: async () => undefined,
  });
  const base = { run, call: CALL, listing: covering, clock: clockAt(0), now };
  /** The word that settles the call, and what it does, as a line that sends to it ends. */
  const WORD =
    `--accept-unread-call Contact@${CALL.at} of the removal of the run's file settles it at your ` +
    'word, deleting nothing of the call, as that removal undoes the rest of the run';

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

  it('says of a sweep that is previewed that it would settle the call, and gives the file nothing', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };
    const settled = await settleCoveredCall({
      ...base,
      store,
      sweep: { status: 'success', objects: [], unread: [], handWork: [] },
      foreseen: true,
      by: 'sweep',
    });

    expect(settled).toEqual({
      settled: true,
      line:
        '  the call of 3 Contact row(s) the run stopped during would be settled: the sweep looks ' +
        "at Contact through the call's window, and would leave nothing of it there",
    });
    expect(store.settleInFlight).not.toHaveBeenCalled();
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
        'run, which --sweep deletes; 1 made late, which --sweep-late deletes; 1 tied to nothing, ' +
        'which --sweep-untied deletes unless hand work is seen; 150 the call or a person made, ' +
        `which no sweep deletes, created from ` +
        `${covering.window?.from} to ${CALL_ENDS}, at most 3 of them the call's; ` +
        '--sweep-list lists them',
      why: {
        code: 'left',
        left: { tied: 2, late: 1, untied: 1, handWork: 150, kept: 0 },
        window: { ...covering.window, to: CALL_ENDS },
      },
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
        '--sweep-late deletes; 2 the call or a person made, which no sweep deletes, ' +
        `created from ${covering.window?.from} to ${CALL_ENDS}; 2 the ` +
        'sweep kept or the org refused; --sweep-list lists them',
    );
    expect(settled.why).toMatchObject({
      code: 'left',
      left: { tied: 0, late: 1, untied: 0, handWork: 2, kept: 2 },
    });
  });

  it('keeps naming the call, after a sweep, when its object was past the bound a sweep takes, or not read', async () => {
    // Once a sweep had run, an object past the bound counted nothing left.
    const store = { settleInFlight: vi.fn(async () => true) };
    const sweep: ForgeSweepResult = { status: 'success', objects: [], unread: [], handWork: [] };

    const pastBound = await settleCoveredCall({
      ...base,
      store,
      listing: listing(AT - 5_000, AT + SWEEP_TRAIL_MS, {
        found: [{ objectApiName: 'Contact', count: 10_000, names: [], overBound: true }],
      }),
      sweep,
      by: 'sweep',
    });
    const unread = await settleCoveredCall({
      ...base,
      store,
      sweep: { ...sweep, unread: [{ objectApiName: 'Contact', reason: 'QUERY_TIMEOUT' }] },
      by: 'sweep',
    });

    expect(store.settleInFlight).not.toHaveBeenCalled();
    expect(pastBound.line).toBe(
      '  the call of 3 Contact row(s) the run stopped during stays named: 10000 Contact ' +
        "record(s) or more the run's user created in its window, past what a sweep deletes of " +
        'one object: it deletes none of them; look at them in the org, and delete there only ' +
        `what you know the call wrote; once you have, ${WORD}: what stays there is in no file, ` +
        'and no removal names the call again',
    );
    expect(pastBound.unchecked).toBe('handWork');
    expect(pastBound.why).toEqual({ code: 'overBound', count: 10_000 });
    expect(unread.why).toEqual({ code: 'unread', said: 'QUERY_TIMEOUT' });
    expect(unread.unchecked).toBeUndefined();
    expect(unread.line).toBe(
      '  the call of 3 Contact row(s) the run stopped during stays named: the sweep could not ' +
        'read Contact (QUERY_TIMEOUT), and what the call left there is not known: run the same ' +
        'command again; should the org refuse it each time, run it as a user who may read Contact',
    );
  });

  it('judges nothing left of the call’s object while a lookup that may name it the run’s is unread', async () => {
    const unread = [
      {
        objectApiName: 'Account',
        reason: 'What its Main_Contact__c points at … could not be read (QUERY_TIMEOUT)',
        code: 'tieUnread' as const,
        field: 'Main_Contact__c',
        said: 'QUERY_TIMEOUT',
        mayTie: ['Contact'],
      },
    ];
    const settle = (more: Partial<ForgeSweepListing>) =>
      settleCoveredCall({
        ...base,
        store: { settleInFlight: async () => true },
        listing: listing(AT - 5_000, AT + SWEEP_TRAIL_MS, { unread, ...more }),
        by: 'sweep-list',
      });
    const two = [{ objectApiName: 'Contact', count: 2 }];

    const told = await settle({ handWork: two });
    expect(told.unchecked).toBeUndefined();
    expect(told.why).toEqual({
      code: 'unread',
      said: 'QUERY_TIMEOUT',
      tie: 'Account.Main_Contact__c',
    });
    expect(told.line).toBe(
      "  the call of 3 Contact row(s) the run stopped during stays named: 2 Contact record(s) the run's " +
        "user created in its window are still in the org, and Account.Main_Contact__c, which may name some as the run's, " +
        'could not be read (QUERY_TIMEOUT): run the same command again; should the org refuse it ' +
        'each time, run it as a user who may read Account',
    );
    // A lookup that names none of the call's object judges nothing of it,
    // and nothing left of it is nothing, whatever the lookup would name.
    const other = [{ ...unread[0], mayTie: ['Task'] }];
    expect((await settle({ handWork: two, unread: other })).unchecked).toBe('handWork');
    expect((await settle({})).settled).toBe(true);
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
        "the org's clock could not be read, and the call's date is this machine's: " +
        '--sweep-list looks again, and says what settles the call; if it ends the same way, ' +
        "delete the run's records without a sweep, empty them from the org's recycle bin, and " +
        '--sweep-list then gives the word that settles it',
      why: { code: 'clockUnread' },
    });
  });

  it('names no removal of SandForge as a way out where the org takes none', async () => {
    const { line } = await settleCoveredCall({
      ...base,
      store: { settleInFlight: async () => true },
      clock: clockAt(undefined),
      noDelete: true,
      by: 'sweep-list',
    });

    expect(line).toContain("delete the run's records in the org itself, empty them from");
    expect(line).not.toContain('without a sweep');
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
        'the call cannot be placed in the window: look in the org for what the call wrote, 3 ' +
        `Contact record(s) at most, created in the ten minutes after 2026-10-14 08:00 UTC; once ` +
        `you have, ${WORD}`,
    );
    expect(apart.unchecked).toBe('unplaced');
    // An upsert that went on with one more send: what either created is to be looked for.
    const twice = await settleCoveredCall({
      ...base,
      call: { ...base.call, firstAt: new Date(AT - 8 * 60_000).toISOString() },
      store,
      listing: listing(AT + 600_000 - 5_000, AT + 600_000 + SWEEP_TRAIL_MS),
      clock: clockAt(600_000),
      by: 'sweep-list',
    });
    expect(twice.line).toContain(
      'Contact record(s) at most, created between 2026-10-14 07:52 UTC, when it first went, ' +
        'and ten minutes after 2026-10-14 08:00 UTC; once you have, ',
    );
    // Undated, the run's records check nothing, and settle nothing.
    const undated = await settleCoveredCall({
      ...base,
      store,
      clock: { ahead: () => 0, recordsDated: async () => undefined, unseen: async () => undefined },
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
      clock: {
        ahead: () => 600_000,
        recordsDated: async () => undefined,
        unseen: async () => undefined,
      },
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
        "the run's file could not take the mark: free disk space, or restore the right to " +
          'write to that file, and --sweep-list settles the call',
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

/*
 * A run that keeps a Bulk API job no line of its file answers, swept for real
 * on the project's in-memory org, through the calls `sandforge seed --remove`
 * makes (`seedRemovalSweepInput`). Its window stays the one of its own
 * writes: run on to now, it made a sweep take what a later run of this
 * machine created and a task made by hand, and a record made for the run and
 * changed since, without --include-changed.
 */
describe('the window a sweep of a run that keeps a job no line answers looks in', () => {
  const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
  const USER = id('005', 1);
  const ORG_ID = id('00D', 1);
  const JOB = id('750', 9);
  const T0 = Date.parse('2026-12-01T10:00:00.000Z');
  const DAY = 86_400_000;
  const iso = (at: number): string => new Date(at).toISOString();
  const orgDate = (at: number): string => iso(at).replace('Z', '+0000');
  const rec = (recordId: string, created: number, lookups = {}): TiedRow => ({
    Id: recordId,
    Name: recordId,
    CreatedById: USER,
    CreatedDate: orgDate(created),
    LastModifiedDate: orgDate(created),
    LastModifiedById: USER,
    SystemModstamp: orgDate(created),
    ...lookups,
  });
  let dir: string;

  /** A seed run's file in the test's journal. */
  const runFileOf = (runId: string, startedAt: number, lines: unknown[]): void => {
    const runs = join(dir, SEED_RUNS_DIR);
    mkdirSync(runs, { recursive: true });
    const head = {
      run: {
        runId,
        configId: 'sandforge-seed',
        configName: 'sandforge-seed',
        sourceOrgId: 'TGT',
        targetOrgId: 'TGT',
        targetOrganizationId: ORG_ID,
        startedAt: iso(startedAt),
        answersNameJobs: true,
      },
    };
    writeFileSync(
      join(runs, `${runId}.ndjson`),
      [head, ...lines].map((line) => JSON.stringify(line)).join('\n') + '\n',
    );
  };

  /** Run A: an account, then a job of 250 invoices the org can no longer be asked about, no end. */
  const runA = (): void =>
    runFileOf('run-a', T0, [
      { sending: { object: 'Account', rows: 1, at: iso(T0 + 1_000) } },
      { object: 'Account', created: [id('001', 1)], at: iso(T0 + 2_000) },
      { sending: { object: 'Invoice__c', rows: 250, at: iso(T0 + 4_000) } },
      { sending: { object: 'Invoice__c', rows: 250, at: iso(T0 + 4_000), job: JOB } },
    ]);

  const orgWithAccount = (): TiedTargetOrg => {
    const org = tiedTargetOrg(USER);
    org.shape('Account', {
      children: [{ childSObject: 'Task', field: 'WhatId', cascadeDelete: true }],
    });
    org.shape('Task', { references: { WhatId: ['Account'] } });
    org.shape('Invoice__c', {});
    org.add('Account', rec(id('001', 1), T0 + 2_000));
    return org;
  };

  /** What the seed command builds for a sweep of `run`, by the same calls. */
  const chain = async (org: TiedTargetOrg, run: SyncRunKept) => {
    const removal = removalOrg(org.conn as never, 'test');
    const ties = commandSweepTies({
      otherRuns: await otherRunsOf({
        organizationId: ORG_ID,
        alias: 'TGT',
        span: syncRunSpanOf(run),
        own: { runId: run.runId, ids: run.created.flatMap((object) => object.ids) },
        journalDir: dir,
      }),
    });
    const input = await sweepInputOfRun(run, orgClock(), removal, async (serverTime) =>
      seedSweepInput(
        removal,
        run.created,
        {
          objectsRead: [],
          objects: [],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
        } as never,
        undefined,
        callWrites(run, serverTime),
        [],
        { runUserId: USER, ties },
      ),
    );
    return { input, sweepOrg: sweepOrgOf(org.conn as never, 'test') };
  };

  const kept = async (): Promise<SyncRunKept> => {
    const run = await nodeSyncRunCreations(dir, SEED_RUNS_DIR).get('run-a');
    if (!run) throw new Error('no run');
    return run;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'job-window-'));
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes nothing a later run of this machine made, nor a task made by hand, whatever --sweep-untied says', async () => {
    runA();
    const theirs = [id('a01', 11), id('a01', 12), id('a01', 13)];
    runFileOf('run-b', T0 + DAY, [
      { sending: { object: 'Invoice__c', rows: 3, at: iso(T0 + DAY + 1_000) } },
      { object: 'Invoice__c', created: theirs, at: iso(T0 + DAY + 2_000) },
      { end: { at: iso(T0 + DAY + 3_000), status: 'success' } },
    ]);
    const org = orgWithAccount();
    for (const record of theirs) org.add('Invoice__c', rec(record, T0 + DAY + 2_000));
    org.add('Task', rec(id('00T', 1), T0 + 1.5 * DAY));
    vi.setSystemTime(T0 + 2 * DAY);
    const made = await chain(org, await kept());

    const listed = await listSweep(made.sweepOrg, made.input, []);
    const sweep = await sweepRunRecords(made.sweepOrg, made.input, {
      includeChanged: false,
      removalSpans: [],
      sweepUntied: true,
    });

    expect(listed.window?.to).toBe('2026-12-01T10:01:04Z');
    expect(listed.looked).toContain('Invoice__c');
    expect(listed.found).toEqual([]);
    expect(sweep.objects.reduce((sum, object) => sum + object.deleted, 0)).toBe(0);
    expect(org.deletes).toEqual([]);
  });

  /** The run's jobs, each read back in error, as a removal says them. */
  const linesOf = (run: SyncRunKept): string[] =>
    jobLines(
      (run.jobs ?? []).map((call) => ({
        job: call.job ?? '',
        objectApiName: call.objectApiName,
        rows: call.rows,
        at: call.at,
        read: { state: 'unread' as const, reason: 'NOT_FOUND' },
        answered: false,
      })),
      'TGT',
      { run },
    );

  it('looks, for a run that ended, through its records’ window alone, which ends before its job went: and says so', async () => {
    // A seed that threw ends in failure: its account at once, its job a
    // minute and a half later, the job's invoices five seconds after that.
    runFileOf('run-a', T0, [
      { sending: { object: 'Account', rows: 1, at: iso(T0 + 1_000) } },
      { object: 'Account', created: [id('001', 1)], at: iso(T0 + 2_000) },
      { sending: { object: 'Invoice__c', rows: 250, at: iso(T0 + 90_000) } },
      { sending: { object: 'Invoice__c', rows: 250, at: iso(T0 + 90_000), job: JOB } },
      { end: { at: iso(T0 + 100_000), status: 'failure' } },
    ]);
    const org = orgWithAccount();
    for (let n = 1; n <= 250; n++) org.add('Invoice__c', rec(id('a01', n), T0 + 95_000));
    vi.setSystemTime(T0 + 2 * DAY);
    const run = await kept();
    const made = await chain(org, run);

    const listed = await listSweep(made.sweepOrg, made.input, []);

    expect(listed.window?.to).toBe('2026-12-01T10:01:02Z');
    expect(listed.looked).toContain('Invoice__c');
    expect(listed.found).toEqual([]);
    expect(linesOf(run)[0]).toContain(
      "--sweep-list shows what the run's user created on Invoice__c in the window of the " +
        "run's records, which ends a minute after the last of them and may end before the job went",
    );
    expect(linesOf(run)[0]).toContain("It went 2026-12-01 10:01 UTC by this machine's clock");
  });

  it('has no window, for a run that ended with its job its only write: and says so', async () => {
    runFileOf('run-a', T0, [
      { sending: { object: 'Invoice__c', rows: 250, at: iso(T0 + 4_000) } },
      { sending: { object: 'Invoice__c', rows: 250, at: iso(T0 + 4_000), job: JOB } },
      { end: { at: iso(T0 + 10_000), status: 'failure' } },
    ]);
    const org = orgWithAccount();
    for (let n = 1; n <= 250; n++) org.add('Invoice__c', rec(id('a01', n), T0 + 9_000));
    vi.setSystemTime(T0 + 2 * DAY);
    const run = await kept();
    const made = await chain(org, run);

    const listed = await listSweep(made.sweepOrg, made.input, []);

    expect(listed.refusal).toContain('The target did not date this run’s writes');
    expect(listed.looked).toEqual([]);
    expect(linesOf(run)[0]).toContain(
      '--sweep-list has no window to look in: the run ended with no record of its own to date it.',
    );
  });

  it('keeps a record made for the run and changed since, without --include-changed', async () => {
    runA();
    const org = orgWithAccount();
    org.add('Task', {
      ...rec(id('00T', 7), T0 + 7_000, { WhatId: id('001', 1) }),
      LastModifiedDate: orgDate(T0 + DAY),
      SystemModstamp: orgDate(T0 + DAY),
    });
    vi.setSystemTime(T0 + 2 * DAY);
    const made = await chain(org, await kept());

    const sweep = await sweepRunRecords(made.sweepOrg, made.input, {
      includeChanged: false,
      removalSpans: [],
    });

    expect(sweep.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Task', found: 1, deleted: 0, keptChanged: 1 }),
    ]);
    expect(org.deletes).toEqual([]);
  });
});
