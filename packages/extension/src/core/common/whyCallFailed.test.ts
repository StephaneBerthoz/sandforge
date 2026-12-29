import { describe, expect, it } from 'vitest';
import { refusedByProxy } from './orgNotReached.js';
import { whyCallFailed } from './whyCallFailed.js';

const HOST = 'acme--uat.sandbox.my.salesforce.com';

describe('why a call failed', () => {
  it.each([
    [
      'a call that broke',
      new Error(`request to https://${HOST}/services/Soap/m/68.0 failed, reason: socket hang up`),
      { cause: 'network', said: 'socket hang up' },
    ],
    [
      'a proxy that refused it',
      refusedByProxy(403, HOST, undefined),
      { cause: 'proxy', said: 'HTTP 403' },
    ],
    [
      'a session that ended',
      Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' }),
      { cause: 'session' },
    ],
    [
      'anything else the org said',
      Object.assign(new Error('no access'), { errorCode: 'INSUFFICIENT_ACCESS' }),
      { cause: 'refused', said: 'INSUFFICIENT_ACCESS: no access' },
    ],
  ])('tells %s, never the host of the org', (_what, err, why) => {
    expect(whyCallFailed(err)).toEqual(why);
    expect(JSON.stringify(whyCallFailed(err))).not.toContain(HOST);
  });
});
