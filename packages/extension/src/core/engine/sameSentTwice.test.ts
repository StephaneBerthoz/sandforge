import { describe, expect, it, vi } from 'vitest';
import { neverLeft, refusedByProxy } from '../common/orgNotReached.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { OrgConnectionError } from '../connection/OrgConnectionError.js';
import {
  goesAgainByItsSender,
  sendUntilAnswered,
  sentAgainByItsSender,
  sentSince,
  tellingSendsAgain,
  type SentBefore,
} from './sameSentTwice.js';

const unreachable = (): Error =>
  Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
const lost = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const refused = (): Error =>
  Object.assign(new Error('insufficient access rights'), {
    errorCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
  });

/** A call that breaks as `threw` says, in turn, then is answered. */
function aCall(threw: Array<() => Error>) {
  const before: SentBefore[] = [];
  const waited: number[] = [];
  const send = vi.fn(async (sent: SentBefore): Promise<string> => {
    before.push(sent);
    const next = threw.shift();
    if (next) throw next();
    return 'answered';
  });
  const wait = async (ms: number): Promise<void> => void waited.push(ms);
  return { send, before, waited, wait };
}

describe('a call the network broke', () => {
  it('goes again when its answer was lost, for one that comes to the same sent twice', async () => {
    const { send, before, waited, wait } = aCall([lost, unreachable]);

    await expect(sendUntilAnswered(send, { sameTwice: true, wait })).resolves.toBe('answered');

    // When the one whose answer was lost broke, not the one that never left.
    const { lostAt } = before[1];
    expect(lostAt).toBeGreaterThanOrEqual(before[0].firstSentAt);
    expect(before).toEqual([
      { resends: 0, answerLost: false, firstSentAt: expect.any(Number), went: false },
      { resends: 1, answerLost: true, firstSentAt: before[0].firstSentAt, lostAt, went: true },
      { resends: 2, answerLost: true, firstSentAt: before[0].firstSentAt, lostAt, went: true },
    ]);
    expect(waited).toHaveLength(2);
    expect(waited[0]).toBeLessThanOrEqual(2_000);
    expect(waited[1]).toBeGreaterThanOrEqual(2_000);
  });

  it('is dated from the first of all its sends when its sender sends it again after these', async () => {
    const { send, before, wait } = aCall([lost]);
    await sentSince({ firstSentAt: 1_000 }, () =>
      sendUntilAnswered(send, { sameTwice: true, wait }),
    );
    expect(before).toMatchObject([
      { resends: 0, answerLost: false, firstSentAt: 1_000, went: true },
      { resends: 1, answerLost: true, firstSentAt: 1_000, lostAt: expect.any(Number), went: true },
    ]);
  });

  it('goes once when its answer was lost, for an insert, and again when it never arrived', async () => {
    const insert = aCall([lost]);
    await expect(
      sendUntilAnswered(insert.send, { sameTwice: false, wait: insert.wait }),
    ).rejects.toThrow('socket hang up');
    expect(insert.send).toHaveBeenCalledTimes(1);

    const never = aCall([unreachable]);
    await sendUntilAnswered(never.send, { sameTwice: false, wait: never.wait });
    expect(never.send).toHaveBeenCalledTimes(2);
  });

  it('goes four times at most, and then throws what the network said', async () => {
    const { send, wait } = aCall(Array.from({ length: 9 }, () => lost));
    await expect(sendUntilAnswered(send, { sameTwice: true, wait })).rejects.toThrow(
      /^socket hang up$/,
    );
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('is never sent again once the org refused it', async () => {
    const { send, wait } = aCall([refused]);
    await expect(sendUntilAnswered(send, { sameTwice: true, wait })).rejects.toThrow(
      'insufficient access rights',
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('still says the org may have carried it out when it is refused after an answer was lost', async () => {
    const { send, wait } = aCall([lost, refused]);
    const threw: unknown = await sendUntilAnswered(send, { sameTwice: true, wait }).catch(
      (err: unknown) => err,
    );
    expect((threw as Error).message).toBe(
      'socket hang up; sent again: INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights',
    );
    expect(whatTheWriteLeft(threw)).toBe('may-have-written');
  });

  it('still says so when its next send never left, was refused by a proxy, or sent nothing', async () => {
    const url = 'https://acme.my.salesforce.com/services/data';
    const cut = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const untrusted = Object.assign(new Error('self-signed certificate'), {
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
    });
    const refused = refusedByProxy(502, 'acme.my.salesforce.com', undefined);
    for (const after of [
      neverLeft(cut, url, undefined),
      refused,
      new OrgConnectionError('PROXY_REFUSED', 'org-1', refused.said, { cause: refused }),
      neverLeft(untrusted, url, undefined),
    ]) {
      const { send, wait } = aCall([lost, () => after as Error]);
      const threw: unknown = await sendUntilAnswered(send, {
        sameTwice: true,
        most: 1,
        wait,
      }).catch((err: unknown) => err);
      expect(whatTheWriteLeft(threw)).toBe('may-have-written');
      // As a row keeps it: its message alone.
      expect(whatTheWriteLeft(new Error((threw as Error).message))).toBe('may-have-written');
    }
  });

  it.each([
    [407, false],
    [403, false],
    [429, true],
    [502, true],
    [503, true],
    [504, true],
  ])('goes again to a proxy that answered HTTP %i: %s', async (status, again) => {
    const refused = refusedByProxy(status, 'acme.my.salesforce.com', undefined);
    for (const sameTwice of [true, false]) {
      const { send, waited, wait } = aCall([() => refused]);
      const threw: unknown = await sendUntilAnswered(send, { sameTwice, most: 1, wait }).catch(
        (err: unknown) => err,
      );
      expect(threw === refused).toBe(!again);
      expect(waited).toHaveLength(again ? 1 : 0);
    }
  });

  it('neither waits nor goes again once the run is stopped', async () => {
    const stoppedFirst = aCall([lost]);
    await expect(
      sendUntilAnswered(stoppedFirst.send, {
        sameTwice: true,
        wait: stoppedFirst.wait,
        stopped: () => true,
      }),
    ).rejects.toThrow('socket hang up');
    expect(stoppedFirst.waited).toEqual([]);

    let stopped = false;
    const stoppedMeanwhile = aCall([lost]);
    await expect(
      sendUntilAnswered(stoppedMeanwhile.send, {
        sameTwice: true,
        wait: async () => void (stopped = true),
        stopped: () => stopped,
      }),
    ).rejects.toThrow('socket hang up');
    expect(stoppedMeanwhile.send).toHaveBeenCalledTimes(1);
  });

  it('says what broke it before each wait, and that it goes again after', async () => {
    const said: unknown[] = [];
    const { send, wait } = aCall([lost]);
    await sendUntilAnswered(send, {
      sameTwice: true,
      wait,
      waiting: (cause, delayMs, resends) =>
        said.push([(cause as Error).message, delayMs > 0, resends]),
      goesAgain: () => said.push('goes'),
    });
    expect(said).toEqual([['socket hang up', true, 0], 'goes']);
  });
});

describe('sentAgainByItsSender', () => {
  it('is known of the calls made in it alone', async () => {
    const known = await sentAgainByItsSender(async () => {
      await Promise.resolve();
      return goesAgainByItsSender();
    });
    expect([goesAgainByItsSender(), known]).toEqual([false, true]);
  });
});

describe('what is told of a call that goes again', () => {
  it('is said to all who hold it, the outer first, before it goes, and whether an answer was lost', async () => {
    const { send, wait } = aCall([unreachable, lost]);
    const told: string[] = [];
    const telling = (who: string) => async (answerLost: boolean) => {
      await Promise.resolve();
      told.push(`${who} ${answerLost} after ${send.mock.calls.length}`);
    };

    await tellingSendsAgain(telling('run'), () =>
      tellingSendsAgain(telling('note'), () => sendUntilAnswered(send, { sameTwice: true, wait })),
    );

    expect(told).toEqual([
      'run false after 1',
      'note false after 1',
      'run true after 2',
      'note true after 2',
    ]);
  });

  it('keeps the call from going when it cannot be written, which then ends as its last send did', async () => {
    const { send, wait } = aCall([lost]);
    const full = () => Promise.reject(new Error('no space left'));

    const thrown: unknown = await tellingSendsAgain(full, () =>
      sendUntilAnswered(send, { sameTwice: true, wait }),
    ).catch((err: unknown) => err);

    expect(send).toHaveBeenCalledTimes(1);
    expect(whatTheWriteLeft(thrown)).toBe('may-have-written');
  });
});
