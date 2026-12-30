import { CONNECTION_ERROR_CODES } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import { OrgConnectionError, type OrgConnectionErrorCode } from './OrgConnectionError';
import { sendHandlerError } from '../../bridge/handlers/HandlerTypes';

describe('OrgConnectionError', () => {
  it('starts its message with its code, as a Salesforce refusal does', () => {
    const err = new OrgConnectionError('ORG_AUTH_EXPIRED', 'org-1', 'The session has expired.');

    expect(err.message).toBe('ORG_AUTH_EXPIRED: The session has expired.');
    expect(err.code).toBe('ORG_AUTH_EXPIRED');
    expect(err.orgId).toBe('org-1');
    expect(err).toBeInstanceOf(Error);
  });

  it('has no code a page that answers under it does not know', () => {
    const codes: Record<OrgConnectionErrorCode, true> = {
      ORG_AUTH_EXPIRED: true,
      ORG_TEMPORARILY_UNREACHABLE: true,
      ORG_NOT_REACHED: true,
      ORG_UNAVAILABLE: true,
      ORG_ADDRESS_EMPTY: true,
      ORG_ANSWERED_PAGE: true,
      SCRATCH_ORG_EXPIRED: true,
      PROXY_REFUSED: true,
      PROXY_NOT_REACHED: true,
      PROXY_ADDRESS_UNREADABLE: true,
      PROXY_NOT_TLS: true,
      CERTIFICATE_NOT_TRUSTED: true,
      CERTIFICATE_EXPIRED: true,
      CERTIFICATE_WRONG_NAME: true,
      TLS_FAILED: true,
    };
    expect([...CONNECTION_ERROR_CODES].sort()).toEqual(Object.keys(codes).sort());
  });

  it('is made again whole, as another error', () => {
    const cause = new Error('underneath');
    const err = new OrgConnectionError(
      'PROXY_REFUSED',
      'org-1',
      'No: PROXY_REFUSED: 407.',
      { cause },
      {
        org: 'UAT',
        status: 407,
      },
    );
    expect(err.again()).toEqual(err);
    expect(err.again()).not.toBe(err);
    expect(err.again().cause).toBe(cause);
    expect(new OrgConnectionError('ORG_AUTH_EXPIRED', 'org-1', 'No.').again()).not.toHaveProperty(
      'cause',
    );
  });

  it("gives a module's error its code and org, where the handler named neither", () => {
    const postToWebview = vi.fn();
    const deps = { log: vi.fn(), broker: { postToWebview }, nextId: () => 'id-1' };

    sendHandlerError(
      deps as never,
      'seed:execute',
      'seed:error',
      { id: 'req-1' } as never,
      new OrgConnectionError('ORG_AUTH_EXPIRED', 'org-7', 'The session has expired.'),
    );

    expect(postToWebview.mock.calls[0][0]).toMatchObject({
      type: 'seed:error',
      correlationId: 'req-1',
      payload: { code: 'ORG_AUTH_EXPIRED', orgId: 'org-7' },
    });
  });

  it('leaves a code the handler names as it is', () => {
    const postToWebview = vi.fn();
    const deps = { log: vi.fn(), broker: { postToWebview }, nextId: () => 'id-1' };

    sendHandlerError(
      deps as never,
      'seed:execute',
      'seed:error',
      { id: 'req-1' } as never,
      new OrgConnectionError('ORG_TEMPORARILY_UNREACHABLE', 'org-7', 'Try again in a minute.'),
      { code: 'SEED_FAILED' },
    );

    expect(postToWebview.mock.calls[0][0].payload.code).toBe('SEED_FAILED');
  });
});
