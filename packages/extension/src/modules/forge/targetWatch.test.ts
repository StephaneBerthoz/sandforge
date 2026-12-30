import { describe, it, expect } from 'vitest';

import type { ConnectionFacts } from '@sandforge/shared';
import { refusedByProxy } from '../../core/common/orgNotReached.js';
import { tlsNotOpened } from '../../core/common/tlsNotOpened.js';
import {
  OrgConnectionError,
  type OrgConnectionErrorCode,
} from '../../core/connection/OrgConnectionError.js';
import { ForgeTargetLostError, TargetWatch } from './targetWatch.js';

const sessionExpired = () =>
  Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' });
const refusedConnection = () =>
  Object.assign(new Error('connect ECONNREFUSED 192.0.2.1:443'), { code: 'ECONNREFUSED' });
const reset = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const refusedWhole = () =>
  Object.assign(new Error('The object is locked'), { errorCode: 'UNABLE_TO_LOCK_ROW' });
const requestLimit = (of: string) => () =>
  Object.assign(new Error(`${of} Limit exceeded.`), { errorCode: 'REQUEST_LIMIT_EXCEEDED' });

/** Writes of a target that throws what `answers` holds for each call, in turn, and takes it otherwise. */
function watched(...answers: Array<(() => Error) | 'taken'>) {
  const watch = new TargetWatch();
  let sent = 0;
  const answer = async (): Promise<string> => {
    sent++;
    const next = answers.shift() ?? 'taken';
    if (next !== 'taken') throw next();
    return 'taken';
  };
  const deps = watch.watching({ insertRecords: answer, queryRecords: answer });
  const write = (): Promise<unknown> => deps.insertRecords().catch((err: unknown) => err);
  /** What the run stops with, or nothing while its target is there. */
  const stoppedBy = (): unknown => {
    try {
      watch.stopIfGone();
      return undefined;
    } catch (err: unknown) {
      return err;
    }
  };
  return { watch, deps, write, stoppedBy, sent: () => sent };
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
  });

  it.each([
    [
      'its session is over',
      'session',
      1,
      sessionExpired,
      'INVALID_SESSION_ID: Session expired or invalid',
      'Its session is over: connect to the target org again, then resume the run.',
    ],
    [
      'no call reaches it',
      'unreached',
      4,
      refusedConnection,
      'connect ECONNREFUSED 192.0.2.1:443',
      'No call reaches it: resume the run once the target org answers again.',
    ],
    [
      'it has no request left to give',
      'requests',
      1,
      requestLimit('TotalRequests'),
      'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
      'It gives no more API requests until its last 24 hours hold fewer: resume the run once it does.',
    ],
  ] as const)(
    'says what to do before the run is taken up when %s',
    async (_when, loss, calls, dies, why, first) => {
      const { write, stoppedBy } = watched(...Array.from({ length: calls }, () => dies));
      for (let call = 0; call < calls; call++) {
        expect(stoppedBy()).toBeUndefined();
        await write();
      }
      const stopped = stoppedBy();
      expect(stopped).toBeInstanceOf(ForgeTargetLostError);
      const happened =
        `The target could no longer be written to (${why}), and the run stopped there: what it ` +
        'wrote is kept, and nothing after it was sent.';
      const code = {
        session: 'SESSION_REFUSED',
        unreached: 'ORG_TEMPORARILY_UNREACHABLE',
        requests: 'REQUEST_LIMIT_EXCEEDED',
      }[loss];
      expect(stopped).toMatchObject({ loss, code, happened, message: `${happened} ${first}` });
    },
  );

  /** An error of a session asked anew for a call, which then never went. */
  const noConnection = (code: OrgConnectionErrorCode, detail: string, facts?: ConnectionFacts) =>
    new OrgConnectionError(code, 'org-2', detail, undefined, facts);

  // Its session over, a target was said not to answer: "resume the run once the target org
  // answers again", of an org that never would.
  it('says the session that ended when each call asked for it anew and had none', async () => {
    const ended = () =>
      noConnection('ORG_AUTH_EXPIRED', 'The session with "UAT" has expired. Reconnect it.', {
        org: 'UAT',
      });
    const { write, stoppedBy } = watched(ended, ended, ended, ended);
    for (let call = 0; call < 4; call++) await write();
    const stopped = stoppedBy() as ForgeTargetLostError;
    expect(stopped).toMatchObject({
      loss: 'session',
      trouble: { code: 'ORG_AUTH_EXPIRED', orgId: 'org-2', facts: { org: 'UAT' } },
    });
    expect(stopped.message).toBe(
      'The target could no longer be written to (ORG_AUTH_EXPIRED: The session with "UAT" has ' +
        'expired. Reconnect it.), and the run stopped there: what it wrote is kept, and nothing ' +
        'after it was sent. Its session is over: connect to the target org again, then resume the run.',
    );
  });

  it('says so of a pass whose last call alone had no session', async () => {
    const { watch, write } = watched(() => noConnection('ORG_AUTH_EXPIRED', 'Reconnect it.'));
    await write();
    expect(() => watch.stopIfUnreached()).toThrow(
      expect.objectContaining({ loss: 'session' }) as Error,
    );
  });

  const untrusted = () =>
    tlsNotOpened({ code: 'CERTIFICATE_NOT_TRUSTED', system: 'CERT_UNTRUSTED' }, 'UAT');

  it('stops at the first call a certificate refuses, and has it set right before the resume', async () => {
    const { write, stoppedBy } = watched(untrusted);
    await write();
    const stopped = stoppedBy() as ForgeTargetLostError;
    expect(stopped).toMatchObject({
      loss: 'unreached',
      toSetRight: 'Do that first.',
      trouble: { code: 'CERTIFICATE_NOT_TRUSTED', facts: { org: 'UAT', why: 'CERT_UNTRUSTED' } },
    });
    expect(stopped.message).toContain(untrusted().fix);
    expect(stopped.message).toMatch(/ was sent\. Do that first\. Then resume the run\.$/);
  });

  it('says what sets a proxy right, where the error of the call does not', async () => {
    const refused = () => refusedByProxy(407, 'acme.my.salesforce.com', undefined);
    const bare = () => noConnection('PROXY_REFUSED', '"UAT" was not reached.', { org: 'UAT' });
    const over = () => Object.assign(bare(), { cause: refused() });
    const { write, stoppedBy } = watched(over, over, over, over);
    for (let call = 0; call < 4; call++) await write();
    expect(stoppedBy()).toMatchObject({
      toSetRight: refused().fix,
      trouble: { code: 'PROXY_REFUSED' },
      message: expect.stringMatching(/ Then resume the run\.$/) as unknown,
    });
  });

  it('keeps an org that does not answer waited for, and names no org it was not told', async () => {
    const { write, stoppedBy } = watched(...Array.from({ length: 4 }, () => refusedConnection));
    for (let call = 0; call < 4; call++) await write();
    const stopped = stoppedBy() as ForgeTargetLostError;
    expect(stopped.toSetRight).toBeUndefined();
    expect(stopped.trouble).toEqual({ code: 'ORG_NOT_REACHED', facts: { why: 'ECONNREFUSED' } });
  });

  it('has no run resumed into a scratch org past its date', () => {
    const gone = noConnection('SCRATCH_ORG_EXPIRED', 'It expired on 2026-01-31.');
    expect(new ForgeTargetLostError(gone, 'unreached').message).toMatch(
      /What the run wrote went with that org: run the clone again into another one\.$/,
    );
  });

  it('goes on past an org that runs too many requests at once', async () => {
    const { watch, write } = watched(requestLimit('ConcurrentRequests (Concurrent API Requests)'));
    await write();
    expect(() => watch.stopIfUnreached()).not.toThrow();
  });

  it.each([
    ['its session over', [sessionExpired], 0],
    ['its requests spent', [requestLimit('TotalRequests')], 0],
    ['no call reaching it, save one to see', Array.from({ length: 5 }, () => refusedConnection), 1],
  ] as const)('sends nothing more to a target gone, %s', async (_how, answers, more) => {
    const { watch, write, sent } = watched(...answers);
    for (let call = 0; call < 4 && !watch.gone; call++) await write();
    const before = sent();
    const thrown = await write();
    expect(await write()).toBe(await write());
    expect(sent() - before).toBe(more);
    expect(thrown).toBeInstanceOf(Error);
    expect(watch.gone).toBe(true);
  });

  it('takes a target that answers the call after for back', async () => {
    const { watch, write } = watched(...Array.from({ length: 4 }, () => refusedConnection));
    for (let call = 0; call < 4; call++) await write();
    expect(watch.gone).toBe(true);
    await expect(write()).resolves.toBe('taken');
    expect(() => watch.stopIfUnreached()).not.toThrow();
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
