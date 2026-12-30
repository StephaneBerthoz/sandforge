import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  READ_RETRIES,
  askedAgain,
  isExpiredCursor,
  isPassingFailure,
  mayPassByTheNextRun,
  pagesAskedAgain,
  sleep,
} from './passingFailure.js';
import { refusedByProxy } from './orgNotReached.js';
import { tlsNotOpened } from './tlsNotOpened.js';

const dropped = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const refused = (): Error =>
  Object.assign(new Error('No such column'), { errorCode: 'INVALID_FIELD' });
const expired = (): Error =>
  Object.assign(new Error('invalid query locator'), { errorCode: 'INVALID_QUERY_LOCATOR' });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** What a promise comes to, every wait it takes passed at once. */
async function settled<T>(promise: Promise<T>): Promise<T | Error> {
  const outcome = promise.catch((err: unknown) => err as Error);
  await vi.runAllTimersAsync();
  return outcome;
}

describe('isPassingFailure and isExpiredCursor', () => {
  it.each([
    [dropped(), true, false],
    [Object.assign(new Error('down'), { statusCode: 503 }), true, false],
    [new Error('SERVER_UNAVAILABLE: try later'), true, false],
    [expired(), false, true],
    [refused(), false, false],
    [undefined, false, false],
  ])('tells what may pass from what will not: %s', (err, passing, cursor) => {
    expect(isPassingFailure(err)).toBe(passing);
    expect(isExpiredCursor(err)).toBe(cursor);
  });
});

describe('mayPassByTheNextRun', () => {
  const answered = (errorCode: string): Error => Object.assign(new Error('no'), { errorCode });

  it.each([
    [dropped(), true],
    [expired(), true],
    [answered('REQUEST_LIMIT_EXCEEDED'), true],
    [new Error('QUERY_TIMEOUT: Your query request was running for too long.'), true],
    [answered('INVALID_SESSION_ID'), true],
    // The proxy or the certificate of today: nothing the org refuses.
    [refusedByProxy(403, 'acme.example.test', undefined), true],
    [tlsNotOpened({ code: 'CERTIFICATE_EXPIRED', system: 'CERT_HAS_EXPIRED' }, 'DEV'), true],
    [refused(), false],
    [answered('INVALID_TYPE'), false],
    [answered('INSUFFICIENT_ACCESS'), false],
    [new Error('Contact: the target org did not describe its fields'), false],
    [undefined, false],
  ])('tells an org that could not answer from one that refuses: %s', (err, passes) => {
    expect(mayPassByTheNextRun(err)).toBe(passes);
  });
});

describe('sleep', () => {
  it('waits its time, and no longer once its signal aborts', async () => {
    const stop = new AbortController();
    const woken: string[] = [];
    const whole = sleep(60_000).then(() => woken.push('whole'));
    const cut = sleep(60_000, stop.signal).then(() => woken.push('cut'));

    await vi.advanceTimersByTimeAsync(20_000);
    expect(woken).toEqual([]);
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(woken).toEqual(['cut']);
    // Nothing is waited for by a stop already asked.
    await sleep(60_000, stop.signal);
    await vi.advanceTimersByTimeAsync(40_000);

    expect(woken).toEqual(['cut', 'whole']);
    await Promise.all([whole, cut]);
  });
});

describe('askedAgain', () => {
  it('asks again a read whose failure may pass, and gives its answer', async () => {
    const read = vi.fn(async () => 'answer');
    read.mockRejectedValueOnce(dropped()).mockRejectedValueOnce(expired());

    expect(await settled(askedAgain(read, () => false))).toBe('answer');
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('asks a bound number of times, and never a read the org refused or a run stopped', async () => {
    const down = vi.fn(async () => Promise.reject(dropped()));
    expect(await settled(askedAgain(down, () => false))).toMatchObject({ code: 'ECONNRESET' });
    expect(down).toHaveBeenCalledTimes(1 + READ_RETRIES);

    const no = vi.fn(async () => Promise.reject(refused()));
    expect(await settled(askedAgain(no, () => false))).toMatchObject({
      errorCode: 'INVALID_FIELD',
    });
    expect(no).toHaveBeenCalledTimes(1);

    down.mockClear();
    await settled(askedAgain(down, () => true));
    expect(down).toHaveBeenCalledTimes(1);
  });
});

describe('pagesAskedAgain', () => {
  const ROWS = ['a', 'b', 'c', 'd'].map((Id) => ({ Id }));

  /** A read of the rows two at a time, which fails before the pages `failing` names, once each. */
  function reading(failing: Array<{ before: string; err: Error }>) {
    const opened: Array<string | undefined> = [];
    const closed = vi.fn();
    const open = async function* (afterId?: string): AsyncGenerator<Array<{ Id: string }>> {
      opened.push(afterId);
      try {
        const rows = ROWS.filter(({ Id }) => afterId === undefined || Id > afterId);
        for (let at = 0; at < rows.length; at += 2) {
          const fault = failing.findIndex(({ before }) => before === rows[at].Id);
          if (fault >= 0) throw failing.splice(fault, 1)[0].err;
          yield rows.slice(at, at + 2);
        }
      } finally {
        closed();
      }
    };
    return { open, opened, closed };
  }

  const read = async (open: Parameters<typeof pagesAskedAgain>[0]): Promise<unknown[]> => {
    const given: unknown[] = [];
    for await (const page of pagesAskedAgain(open, () => false)) {
      given.push(...page.map(({ Id }) => Id));
    }
    return given;
  };

  it('goes on from the last row given, none given twice', async () => {
    const { open, opened } = reading([
      { before: 'a', err: dropped() },
      { before: 'c', err: expired() },
    ]);

    expect(await settled(read(open))).toEqual(['a', 'b', 'c', 'd']);
    expect(opened).toEqual([undefined, undefined, 'b']);
  });

  it('throws what the org refuses, and closes a read its caller leaves', async () => {
    const bad = reading([{ before: 'c', err: refused() }]);
    expect(await settled(read(bad.open))).toMatchObject({ errorCode: 'INVALID_FIELD' });

    const { open, closed } = reading([]);
    const first = async (): Promise<unknown> => {
      for await (const page of pagesAskedAgain(open, () => false)) return page;
      return undefined;
    };
    expect(await settled(first())).toEqual([{ Id: 'a' }, { Id: 'b' }]);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
