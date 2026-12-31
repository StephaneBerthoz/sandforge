import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InFlightCallUnderway, InFlightReconciliation } from './ForgeInFlight.js';
import {
  besideCallsUnderway,
  callsOfTheAnswer,
  callsUnderwayWords,
  lookUntilTheyEnd,
  removalStatusWithCalls,
  removalWaitsForCalls,
  rowsUnderway,
  waitForCallsWords,
  waitingSettles,
  type CallsWait,
} from './callsUnderway.js';

const SENT = '2026-01-05T14:00:00.000Z';
const OVER = '2026-01-05T14:10:00.000Z';

/** A call the org may still be running, `rows` of its rows not found, `leftMs` left of its ten minutes. */
function call(rows: number, leftMs: number, objectApiName = 'Contact'): InFlightCallUnderway {
  return { objectApiName, rows, sentAt: SENT, until: OVER, leftMs };
}

/** What a look found: `over` what this one changes of nothing at all. */
function looked(over: Partial<InFlightReconciliation> = {}): InFlightReconciliation {
  return { calls: 1, found: [], notFound: [], uncertain: [], unread: [], ...over };
}

/** A look at a call still under way, none of its ten contacts there. */
const waiting = (leftMs: number, rows = 10): InFlightReconciliation =>
  looked({
    uncertain: [{ objectApiName: 'Contact', rows }],
    callsUnderway: [call(rows, leftMs)],
  });

describe('what a wait for the calls would settle', () => {
  it('is everything when each row left uncertain went in one of them', () => {
    expect(rowsUnderway(waiting(1))).toBe(10);
    expect(waitingSettles(waiting(1))).toBe(true);
    expect(besideCallsUnderway(waiting(1)).uncertain).toEqual([]);
  });

  it('is not the rows no look can tell, nor what could not be read', () => {
    const both = looked({
      uncertain: [
        { objectApiName: 'Contact', rows: 12 },
        { objectApiName: 'Case', rows: 3 },
      ],
      callsUnderway: [call(10, 1)],
    });

    expect(waitingSettles(both)).toBe(false);
    expect(besideCallsUnderway(both)).toEqual(
      looked({
        uncertain: [
          { objectApiName: 'Contact', rows: 2 },
          { objectApiName: 'Case', rows: 3 },
        ],
      }),
    );
    expect(
      waitingSettles({
        ...waiting(1),
        unread: [{ objectApiName: 'Contact', reason: 'socket hang up' }],
      }),
    ).toBe(false);
  });

  it('is nothing of a run that left no call', () => {
    expect(rowsUnderway(undefined)).toBe(0);
    expect(callsOfTheAnswer(undefined)).toEqual([]);
  });
});

describe('what is said of them', () => {
  it('says why nothing is written, and from when to come back: once the last of them is over', () => {
    const later = {
      ...call(4, 480_000, 'Case'),
      sentAt: '2026-01-05T14:01:00.000Z',
      until: '2026-01-05T14:11:00.000Z',
    };

    const callsUnderway = [call(10, 420_000), later];

    expect(waitForCallsWords({ callsUnderway }, 'DEV', 'Run the same --resume again')).toBe(
      '10 Contact row(s) went in a call sent at 2026-01-05T14:00:00.000Z, which DEV may still be ' +
        'running; 4 Case row(s) went in a call sent at 2026-01-05T14:01:00.000Z, which DEV may ' +
        'still be running: the run stopped before the answer, and DEV shows none of these rows ' +
        'yet. Written again now, they could be there twice. Nothing was written. Run the same ' +
        '--resume again from 2026-01-05T14:11:00.000Z, in about 8 minute(s): what DEV took of ' +
        'them is known then.',
    );
  });

  it('names the record the org holds with the values of a row, and does not say that it shows none', () => {
    const alike = [
      { objectApiName: 'Contact', ids: ['003000000000007AAA'] },
      // Of a call that is over: said with the rows no wait settles.
      { objectApiName: 'Case', ids: ['500000000000001AAA'] },
    ];
    const said = (rows: number) =>
      waitForCallsWords({ callsUnderway: [call(rows, 420_000)], alike }, 'DEV', 'Retry the run');

    expect(said(1)).toBe(
      '1 Contact row(s) went in a call sent at 2026-01-05T14:00:00.000Z, which DEV may still be ' +
        'running: the run stopped before the answer, and DEV holds record(s) of the same values, ' +
        'which nothing says the call wrote: 1 Contact (003000000000007AAA). Written again now, ' +
        'they could be there twice. Nothing was written. Retry the run from ' +
        '2026-01-05T14:10:00.000Z, in about 7 minute(s): what DEV took of them is known then, ' +
        'but for the record(s) named: look at them there meanwhile.',
    );
    expect(said(3)).toContain('(003000000000007AAA); it shows none of the other rows yet.');
  });

  it('says of a removal what takes what they write, one line per object', () => {
    const calls = callsOfTheAnswer({ callsUnderway: [call(10, 1), call(5, 2)] });
    const now = Date.parse('2026-01-05T14:04:30.000Z');

    expect(calls[0]).toEqual({ objectApiName: 'Contact', rows: 10, sentAt: SENT, until: OVER });
    expect(callsUnderwayWords(calls, 'DEV', 'run this line again', now)).toEqual([
      '15 Contact row(s) went in 2 calls, the last one sent at 2026-01-05T14:00:00.000Z, which ' +
        'DEV may still be running: run this line again from 2026-01-05T14:10:00.000Z, in about ' +
        '6 minute(s), which deletes what it wrote.',
    ]);
    expect(removalWaitsForCalls(calls, 'DEV')).toMatch(
      /run the removal again from .+ Nothing was deleted\.$/,
    );
  });

  it('ends partial a removal that took all it knows of, and leaves any other end as it is', () => {
    const calls = callsOfTheAnswer(waiting(1));

    expect(removalStatusWithCalls('success', calls)).toBe('partial');
    expect(removalStatusWithCalls('success', [])).toBe('success');
    expect(removalStatusWithCalls('failure', calls)).toBe('failure');
  });
});

describe('looking until they end', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('looks once when no call may still be running', async () => {
    const look = vi.fn(async () => looked({ notFound: [{ objectApiName: 'Contact', rows: 10 }] }));
    const onWait = vi.fn();

    const reconciled = await lookUntilTheyEnd(look, { onWait });

    expect(look).toHaveBeenCalledTimes(1);
    expect(onWait).not.toHaveBeenCalled();
    expect(reconciled.notFound).toEqual([{ objectApiName: 'Contact', rows: 10 }]);
  });

  it('looks again after 15 seconds, 30, then a minute at a time, never past the end of the last call', async () => {
    const waits: number[] = [];
    let at = 0;
    const started = Date.now();
    const look = vi.fn(async () => {
      at = Date.now() - started;
      const leftMs = Math.max(0, 130_000 - at);
      return leftMs > 0 ? waiting(leftMs) : looked();
    });

    const over = lookUntilTheyEnd(look, { onWait: (wait) => waits.push(wait.nextMs) });
    await vi.advanceTimersByTimeAsync(600_000);
    await over;

    expect(waits).toEqual([15_000, 30_000, 60_000, 26_000]);
    expect(at).toBe(131_000);
  });

  it('ends as soon as the rows are found, and keeps what every look found', async () => {
    const looks = [
      looked({
        calls: 2,
        found: [{ objectApiName: 'Account', rows: 1 }],
        uncertain: [{ objectApiName: 'Contact', rows: 10 }],
        callsUnderway: [call(10, 500_000)],
        lookedFor: new Set(['a']),
      }),
      looked({
        found: [{ objectApiName: 'Contact', rows: 10 }],
        lookedFor: new Set(['b']),
      }),
    ];
    const said: CallsWait[] = [];

    const over = lookUntilTheyEnd(async () => looks.shift()!, {
      onWait: (wait) => said.push(wait),
    });
    await vi.advanceTimersByTimeAsync(15_000);
    const reconciled = await over;

    expect(said).toEqual([
      expect.objectContaining({
        objects: [{ objectApiName: 'Contact', rows: 10 }],
        until: OVER,
        leftMs: 500_000,
        nextMs: 15_000,
      }),
    ]);
    expect(reconciled).toMatchObject({
      calls: 2,
      found: [
        { objectApiName: 'Account', rows: 1 },
        { objectApiName: 'Contact', rows: 10 },
      ],
      uncertain: [],
    });
    expect(reconciled.callsUnderway).toBeUndefined();
    expect([...(reconciled.lookedFor ?? [])]).toEqual(['a', 'b']);
  });

  it('stops where it is when told to, the calls still under way', async () => {
    const stop = new AbortController();
    const look = vi.fn(async () => waiting(500_000));

    const over = lookUntilTheyEnd(look, { signal: stop.signal });
    await vi.advanceTimersByTimeAsync(5_000);
    stop.abort();

    expect((await over).callsUnderway).toHaveLength(1);
    expect(look).toHaveBeenCalledTimes(1);
  });

  it('waits for nothing when what it found is not worth the wait', async () => {
    const look = vi.fn(async () => waiting(500_000));

    const reconciled = await lookUntilTheyEnd(look, { goesOn: () => false });

    expect(look).toHaveBeenCalledTimes(1);
    expect(reconciled.callsUnderway).toHaveLength(1);
  });
});
