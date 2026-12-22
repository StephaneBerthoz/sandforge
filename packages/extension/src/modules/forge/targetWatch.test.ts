import { describe, it, expect } from 'vitest';

import { ForgeTargetLostError, TargetWatch } from './targetWatch.js';

const sessionExpired = () =>
  Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' });
const refusedConnection = () =>
  Object.assign(new Error('connect ECONNREFUSED 192.0.2.1:443'), { code: 'ECONNREFUSED' });
const reset = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const refusedWhole = () =>
  Object.assign(new Error('The object is locked'), { errorCode: 'UNABLE_TO_LOCK_ROW' });

/** Writes of a target that throws what `answers` holds for each call, in turn, and takes it otherwise. */
function watched(...answers: Array<(() => Error) | 'taken'>) {
  const watch = new TargetWatch();
  const answer = async (): Promise<string> => {
    const next = answers.shift() ?? 'taken';
    if (next !== 'taken') throw next();
    return 'taken';
  };
  const deps = watch.watching({ insertRecords: answer, queryRecords: answer });
  const write = (): Promise<unknown> => deps.insertRecords().catch((err: unknown) => err);
  return { watch, deps, write };
}

describe('TargetWatch', () => {
  it('hands over what a write answers, and throws what it threw', async () => {
    const thrown = sessionExpired();
    const { deps } = watched('taken', () => thrown);
    await expect(deps.insertRecords()).resolves.toBe('taken');
    await expect(deps.insertRecords()).rejects.toBe(thrown);
  });

  it('takes a target for gone as soon as the session is over', async () => {
    const { watch, write } = watched(sessionExpired);
    expect(() => watch.stopIfGone()).not.toThrow();
    await write();
    expect(watch.gone).toBe(true);
    expect(() => watch.stopIfGone()).toThrow(ForgeTargetLostError);
    expect(() => watch.stopIfGone()).toThrow(
      'The target could no longer be written to (INVALID_SESSION_ID: Session expired or invalid), ' +
        'and the run stopped there: what it wrote is kept, and nothing after it was sent.',
    );
  });

  it('takes it for gone once a call and its three resends never reached it', async () => {
    const { watch, write } = watched(...Array.from({ length: 4 }, () => refusedConnection));
    for (let call = 0; call < 3; call++) {
      await write();
      expect(watch.gone).toBe(false);
    }
    await write();
    expect(watch.gone).toBe(true);
  });

  it.each([
    ['taken', 'taken' as const],
    ['refused whole, which is an answer', refusedWhole],
  ])('takes it for there again once a write is %s', async (_how, then) => {
    const { watch, write } = watched(refusedConnection, refusedConnection, then, refusedConnection);
    for (let call = 0; call < 3; call++) await write();
    expect(() => watch.stopIfUnreached()).not.toThrow();
    await write();
    // One call that never arrived ends a pass, and stops nothing within it.
    expect(() => watch.stopIfGone()).not.toThrow();
    expect(() => watch.stopIfUnreached()).toThrow(ForgeTargetLostError);
  });

  it('says nothing of the next call from one whose answer was lost, nor from a read', async () => {
    const { watch, deps, write } = watched(reset, sessionExpired);
    await write();
    await expect(deps.queryRecords()).rejects.toThrow();
    expect(() => watch.stopIfUnreached()).not.toThrow();
  });

  it('knows nothing of the run before once another begins', async () => {
    const { watch, write } = watched(sessionExpired);
    await write();
    watch.begin();
    expect(() => watch.stopIfUnreached()).not.toThrow();
  });
});
