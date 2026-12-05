import { describe, expect, it, vi } from 'vitest';
import type { ForgeSweepListing } from '@sandforge/shared';
import { SWEEP_TRAIL_MS } from '../src/modules/forge/ForgeRunSweep.js';
import {
  callAfterSweep,
  callUncovered,
  callWrites,
  inFlightCallJson,
  inFlightCallLine,
  nothingToRemoveLines,
  orgClock,
  restCallUnderWay,
  settleCoveredCall,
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

describe('the writes a sweep of a run that stopped during a call is dated by', () => {
  const serverTime = vi.fn(async () => CALL.at);

  it('run from its first write to its last, the call among them', () => {
    expect(
      callWrites(
        {
          inFlight: { ...CALL },
          firstWrittenAt: '2026-10-14T08:00:01.000Z',
          lastWriteAt: CALL.at,
        },
        serverTime,
      ),
    ).toEqual({ at: '2026-10-14T08:00:01.000Z', lastAt: CALL.at, serverTime });
  });

  it('are none for a run that stopped during no call, whose records date it as they did', () => {
    expect(callWrites({ firstWrittenAt: CALL.at, lastWriteAt: CALL.at }, serverTime)).toBe(
      undefined,
    );
    expect(callWrites({ inFlight: { ...CALL } }, serverTime)).toBeUndefined();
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
    expect(callUncovered(listing(...window, { looked: ['Account'] }), CALL, ahead)).toBe(
      'the sweep did not look at Contact',
    );
    expect(
      callUncovered(
        listing(...window, { unread: [{ objectApiName: 'Contact', reason: 'refused' }] }),
        CALL,
        ahead,
      ),
    ).toBe('the sweep did not look at Contact');
    expect(callUncovered(listing(...window, { notLooked: ['Contact'] }), CALL, ahead)).toBe(
      'the sweep did not look at Contact',
    );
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

  it('writes the mark to the run’s file and says it, the call named no more', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };

    const settled = await settleCoveredCall({
      store,
      runId: 'run-cut',
      call: CALL,
      listing: covering,
      ahead: 0,
      by: 'sweep-list',
      now,
    });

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
        "at Contact through the call's window, and said above what the run's user created " +
        "there; the run's file names the call no more",
    });
  });

  it('names a sweep as the sweep, which took what was tied to the run and said the rest', async () => {
    const settled = await settleCoveredCall({
      store: { settleInFlight: async () => true },
      runId: 'run-cut',
      call: CALL,
      listing: covering,
      ahead: 0,
      by: 'sweep',
      now,
    });

    expect(settled.line).toContain('is settled: this sweep looked at Contact');
  });

  it('writes nothing and says why the call stays named, when the listing did not cover it', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };

    const settled = await settleCoveredCall({
      store,
      runId: 'run-cut',
      call: CALL,
      listing: covering,
      ahead: undefined,
      by: 'sweep-list',
      now,
    });

    expect(store.settleInFlight).not.toHaveBeenCalled();
    expect(settled).toEqual({
      settled: false,
      line:
        '  the call of 3 Contact row(s) the run stopped during stays named: ' +
        "the org's clock could not be read, and the call's date is this machine's",
    });
  });

  it('says the mark could not be kept, the call named again by the next removal', async () => {
    const failing = {
      settleInFlight: vi.fn(async () => {
        throw new Error('EACCES');
      }),
    };
    const gone = { settleInFlight: vi.fn(async () => false) };

    for (const store of [failing, gone]) {
      const settled = await settleCoveredCall({
        store,
        runId: 'run-cut',
        call: CALL,
        listing: covering,
        ahead: 0,
        by: 'sweep-list',
        now,
      });
      expect(settled.settled).toBe(false);
      expect(settled.line).toContain(
        "the run's file could not take the mark: the next removal names the call again",
      );
    }
  });

  it('leaves a removal the call while it stays named, and none once settled, saying either', async () => {
    const said: string[] = [];
    const clock = { ahead: () => 0 };
    const base = { runId: 'run-cut', call: CALL, by: 'sweep-list' as const, clock, now };
    const say = (line: string): void => {
      said.push(line);
    };

    expect(
      await callAfterSweep({
        ...base,
        store: { settleInFlight: async () => true },
        listing: covering,
        say,
      }),
    ).toBeUndefined();
    expect(
      await callAfterSweep({
        ...base,
        store: { settleInFlight: async () => true },
        listing: undefined,
        say,
      }),
    ).toEqual(CALL);
    // Taken back from its summary, which names no call: nothing to settle, nothing said.
    expect(await callAfterSweep({ ...base, store: undefined, listing: covering, say })).toEqual(
      CALL,
    );
    expect(said).toEqual([
      expect.stringContaining('is settled'),
      expect.stringContaining('stays named: the sweep read nothing'),
    ]);
  });
});
