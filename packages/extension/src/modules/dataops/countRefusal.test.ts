import { beforeEach, describe, expect, it } from 'vitest';

import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';
import { forgetRefusedSessions, noteRefusedSession } from '../../core/connection/refusedSession.js';
import { COUNT_FAILED, countGaveUp, orgReasonCode, tooHeavyToRead } from './countRefusal.js';

const orgError = (errorCode: string, message: string): Error =>
  Object.assign(new Error(message), { errorCode });
const asked = { orgId: 'org-1', objectApiName: 'Contact', onCommandLine: false };
const EXPIRED = orgError('INVALID_SESSION_ID', 'INVALID_SESSION_ID: Session expired or invalid');

describe('countGaveUp', () => {
  beforeEach(() => forgetRefusedSessions());

  it('says a session that ended as one, on the org counted', () => {
    const refusal = countGaveUp(EXPIRED, asked);

    expect(refusal).toBeInstanceOf(OrgConnectionError);
    expect(refusal).toMatchObject({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-1' });
    expect(refusal.message).toContain('as the Contact records were counted');
    expect(refusal.message).toContain('Reconnect the org');
    expect(refusal.message).toContain('Session expired or invalid');
  });

  it('names the org whose session was refused, and what renews it, once that was heard', () => {
    noteRefusedSession({
      org: 'uat',
      alias: 'uat',
      renewal: 'Sign in again: sf org login web --alias uat.',
    });

    const refusal = countGaveUp(EXPIRED, { ...asked, orgId: 'uat', onCommandLine: true });

    expect(refusal).toMatchObject({
      code: 'ORG_AUTH_EXPIRED',
      orgId: 'uat',
      facts: { org: 'uat' },
    });
    expect(refusal.message).toContain('"uat"');
    expect(refusal.message).toContain('sf org login web --alias uat');
  });

  it('hands back a connection that failed as it is, under its own code', () => {
    const failed = new OrgConnectionError('ORG_TEMPORARILY_UNREACHABLE', 'org-1', 'no answer');

    expect(countGaveUp(failed, asked)).toBe(failed);
  });

  it('says any other refusal in the words of the org, under the code of a count', () => {
    const refusal = countGaveUp(orgError('INVALID_TYPE', 'Contact is not supported.'), asked);

    expect(refusal).toMatchObject({ code: COUNT_FAILED });
    expect(refusal.message).toBe('INVALID_TYPE: Contact is not supported.');
  });

  it.each([
    [false, '--object Contact --where'],
    [true, 'give --slices'],
  ])('says what narrows a count too heavy for the org (command line: %s)', (onCommandLine, way) => {
    const refusal = countGaveUp(orgError('QUERY_TIMEOUT', 'Ran for too long.'), {
      ...asked,
      onCommandLine,
    });

    expect(refusal.code).toBe(COUNT_FAILED);
    expect(refusal.message).toContain(way);
    expect(refusal.message).toContain('Nothing was masked.');
  });
});

describe('orgReasonCode', () => {
  it('reads the code of the org, the system’s, or the one a message starts with, and never the message', () => {
    expect(orgReasonCode(orgError('INVALID_TYPE', 'x'))).toBe('INVALID_TYPE');
    expect(orgReasonCode(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe('ECONNRESET');
    expect(orgReasonCode(new Error('QUERY_TIMEOUT: too long'))).toBe('QUERY_TIMEOUT');
    expect(orgReasonCode('jane.doe@corp-sample.test')).toBe('UNKNOWN');
  });

  it('tells a read too heavy from any other refusal', () => {
    expect(tooHeavyToRead(orgError('OPERATION_TOO_LARGE', 'x'))).toBe(true);
    expect(tooHeavyToRead(EXPIRED)).toBe(false);
  });
});
