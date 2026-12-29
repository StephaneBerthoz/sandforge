import { describe, expect, it } from 'vitest';
import { refusedByProxy } from '../../core/common/orgNotReached.js';
import { readFailureSaid, whyNotRead } from './readFailure.js';

const HOST = 'acme--uat.sandbox.my.salesforce.com';

describe('why a type was not read', () => {
  it.each([
    [
      'a call that broke',
      new Error(`request to https://${HOST}/services/Soap/m/68.0 failed, reason: socket hang up`),
      { cause: 'network', said: 'socket hang up' },
      'the org could not be reached (socket hang up)',
    ],
    [
      'a proxy that refused it',
      refusedByProxy(403, HOST, undefined),
      { cause: 'proxy', said: 'HTTP 403' },
      'the proxy of this machine refused the call (HTTP 403)',
    ],
    [
      'a session that ended',
      Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' }),
      { cause: 'session' },
      'the session with the org has expired',
    ],
    [
      'anything else the org said',
      Object.assign(new Error('no access'), { errorCode: 'INSUFFICIENT_ACCESS' }),
      { cause: 'refused', said: 'INSUFFICIENT_ACCESS: no access' },
      'INSUFFICIENT_ACCESS: no access',
    ],
  ])('tells %s, never the host of the org', (_what, err, why, said) => {
    expect(whyNotRead(err)).toEqual(why);
    const line = readFailureSaid({
      componentType: 'PermissionSet',
      side: 'target',
      ...whyNotRead(err),
    });
    expect(line).toBe(`PermissionSet in the target: ${said}`);
    expect(line).not.toContain(HOST);
  });

  it('says a component listed and not returned', () => {
    expect(readFailureSaid({ componentType: 'Flow', side: 'source', cause: 'notReturned' })).toBe(
      'Flow in the source: listed, but not returned',
    );
  });
});
