import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InFlightReconciliation } from '../../modules/forge/ForgeInFlight.js';
import { callsWaitedFor, heldByItsCalls } from './forgeCallsUnderway.js';

const TARGET = '00D000000000001AAA';
const SENT = '2026-01-05T14:00:00.000Z';
const OVER = '2026-01-05T14:10:00.000Z';

/** What a look found: ten contacts of a call still under way, `leftMs` left of its ten minutes, or nothing left. */
function looked(leftMs?: number): InFlightReconciliation {
  const contacts = { objectApiName: 'Contact', rows: 10 };
  const nothing = { calls: 1, found: [], notFound: [], uncertain: [], unread: [] };
  return leftMs === undefined
    ? nothing
    : {
        ...nothing,
        uncertain: [contacts],
        callsUnderway: [{ ...contacts, sentAt: SENT, until: OVER, leftMs }],
      };
}

describe('callsWaitedFor', () => {
  /** What the page is told of the wait, and what stops it. */
  const listening = () => {
    const say = vi.fn();
    const stop = new AbortController();
    const on = {
      signal: stop.signal,
      deps: {
        nextId: () => 'm-2',
        broker: { postToWebview: ({ payload }: { payload: unknown }) => say(payload) },
      },
      msg: { id: 'm-1', type: 'forge:execute' },
    } as unknown as Parameters<typeof callsWaitedFor>[1];
    return { say, stop, on };
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the page what is waited for, then that the wait is over', async () => {
    const looks = [looked(500_000), looked()];
    const { say, on } = listening();

    const over = callsWaitedFor(async () => looks.shift()!, on);
    await vi.advanceTimersByTimeAsync(0);
    expect(say.mock.calls).toEqual([
      [{ objects: [{ objectApiName: 'Contact', rows: 10 }], leftMs: 500_000 }],
    ]);
    await vi.advanceTimersByTimeAsync(15_000);

    expect((await over).callsUnderway).toBeUndefined();
    expect(say).toHaveBeenLastCalledWith({ objects: [], leftMs: 0 });
  });

  it('says nothing of a run that waits for no call', async () => {
    const { say, on } = listening();
    await callsWaitedFor(async () => looked(), on);
    expect(say).not.toHaveBeenCalled();
  });

  it('says the wait is over when it is aborted, and when a look fails', async () => {
    const { say, stop, on } = listening();
    const stopped = callsWaitedFor(async () => looked(500_000), on);
    await vi.advanceTimersByTimeAsync(1_000);
    stop.abort();
    expect((await stopped).callsUnderway).toHaveLength(1);
    expect(say).toHaveBeenLastCalledWith({ objects: [], leftMs: 0 });

    const next = listening();
    let looks = 0;
    const failed = callsWaitedFor(async () => {
      if (looks++ > 0) throw new Error('socket hang up');
      return looked(500_000);
    }, next.on);
    const rejected = expect(failed).rejects.toThrow('socket hang up');
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(next.say).toHaveBeenLastCalledWith({ objects: [], leftMs: 0 });
  });
});

describe('heldByItsCalls', () => {
  const orgManager = { getOrg: () => undefined };

  it('says why, and from when to ask again, in the words of what was asked', () => {
    const removal = heldByItsCalls('removal', looked(420_000), TARGET, orgManager);
    expect(removal?.said).toMatch(
      /^10 Contact row\(s\) went in a call .*run the removal again from /,
    );
    expect(removal?.said).toMatch(/Nothing was deleted\.$/);
    const retry = heldByItsCalls('retry', looked(420_000), TARGET, orgManager);
    expect(retry?.said).toMatch(/Nothing was written\. Retry the run from /);
    // What the page says it from, in its own language.
    const calls = [{ objectApiName: 'Contact', rows: 10, sentAt: SENT, until: OVER }];
    expect([removal?.calls, retry?.calls]).toEqual([calls, calls]);
  });

  it('holds nothing once no call of the run may still be running', () => {
    expect(heldByItsCalls('removal', looked(), TARGET, orgManager)).toBeUndefined();
    expect(heldByItsCalls('retry', undefined, TARGET, orgManager)).toBeUndefined();
  });
});
