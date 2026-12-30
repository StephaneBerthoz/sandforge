import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import {
  expiredScratchWords,
  getJsforceConnection,
  getConnectionPool,
  getCircuitBreaker,
  isUsableAccessToken,
  observeValidatedIdentities,
  NoSfTokenError,
  refreshTokenViaCli,
  renewSessionsFrom,
  resetCircuitBreakers,
  resetConnectionValidation,
  sessionRenewalWords,
} from './ConnectionHelper';
import { orgNotReachedOf, OrgNotReachedError, refusedByProxy } from '../common/orgNotReached';
import { tlsNotOpened } from '../common/tlsNotOpened';
import { whatTheWriteLeft } from '../common/thrownWrite';
import { OrgConnectionError } from './OrgConnectionError';
import { resetSfReading } from './sfRun';
import { connectionCheckRequests } from './connectionChecks';
import type { OrgRegistry } from './OrgRegistry';
import type { OrgManager } from './OrgManager';
import type { SalesforceOrg, ConnectionConfig, UUID } from '@sandforge/shared';
import { OrgSafetyTier, runNoteWords } from '@sandforge/shared';

/** The keys the panel says what `err` says of a session by. */
const saidBy = (err: unknown): string[] | undefined =>
  runNoteWords((err as Error).message)?.words.map(({ key }) =>
    key.replace('runNotes.connection.session.', ''),
  );

const mockIdentity = vi.fn();

vi.mock('jsforce', () => ({
  default: {
    Connection: vi.fn().mockImplementation(function (session?: {
      instanceUrl?: string;
      accessToken?: string;
    }) {
      return {
        identity: mockIdentity,
        instanceUrl: session?.instanceUrl,
        accessToken: session?.accessToken,
      };
    }),
  },
}));

vi.mock('child_process', () => ({
  exec: vi.fn(),
  execFile: vi.fn(),
}));

vi.mock('util', () => ({
  promisify: (fn: unknown) => fn,
}));

import { exec, execFile } from 'child_process';

const mockExec = vi.mocked(exec);
const mockExecFile = vi.mocked(execFile);

/**
 * Stands in for one `sf` run: on Windows, `exec` with a command line; on
 * POSIX, `execFile` with argv. Both are called in their callback form, to keep
 * the child a run past its deadline has stopped, and are routed through these
 * promise-shaped mocks, so tests queue results the same way on every platform.
 */
const mockShellCall = vi.fn();
const mockDirectCall = vi.fn();

function routeStartsThroughMocks(): void {
  mockExec.mockImplementation(((
    command: string,
    options: unknown,
    callback: (err: Error | null, stdout: string, stderr: string) => void,
  ) => {
    void Promise.resolve()
      .then(() => mockShellCall(command, options) as Promise<{ stdout: string; stderr: string }>)
      .then((result) => callback(null, result.stdout, result.stderr))
      .catch((err: unknown) => callback(err as Error, '', ''));
    return { pid: ANOTHER_PID };
  }) as never);
  mockExecFile.mockImplementation(((
    file: string,
    args: string[],
    options: unknown,
    callback: (err: Error | null, stdout: string, stderr: string) => void,
  ) => {
    // `taskkill`, which stops a run past its deadline, answers nothing.
    if (file !== 'sf') return {};
    void Promise.resolve()
      .then(
        () => mockDirectCall(file, args, options) as Promise<{ stdout: string; stderr: string }>,
      )
      .then((result) => callback(null, result.stdout, result.stderr))
      .catch((err: unknown) => callback(err as Error, '', ''));
    return { pid: ANOTHER_PID };
  }) as never);
}

/**
 * `refreshTokenViaCli` branches on `process.platform`:
 * - Windows uses `exec` (shell required for `sf.cmd` PATHEXT resolution)
 * - POSIX uses `execFile` with argv-as-array (no shell — no interpolation)
 *
 * Tests must mock the right one for the current platform; this helper
 * returns the active mock so individual tests stay platform-agnostic.
 */
const mockCliInvoker = process.platform === 'win32' ? mockShellCall : mockDirectCall;

function makeOrg(overrides: Partial<SalesforceOrg> = {}): SalesforceOrg {
  return {
    id: 'org-1',
    alias: 'test-org',
    username: 'admin@test.com',
    instanceUrl: 'https://test.my.salesforce.com',
    orgId: '00D1',
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '62.0', edition: '' },
    status: 'connected',
    lastConnected: new Date().toISOString(),
    tags: [],
    ...overrides,
  };
}

function makeCreds(overrides: Partial<ConnectionConfig> = {}): ConnectionConfig {
  return {
    loginUrl: 'https://test.salesforce.com',
    accessToken: 'token-123',
    instanceUrl: 'https://test.my.salesforce.com',
    username: 'admin@test.com',
    ...overrides,
  };
}

function createMockOrgManager(org?: SalesforceOrg): OrgManager {
  return {
    getOrg: vi.fn().mockReturnValue(org),
    getAllOrgs: vi.fn().mockReturnValue(org ? [org] : []),
    addOrg: vi.fn(),
    removeOrg: vi.fn(),
    updateStatus: vi.fn(),
    endSession: vi.fn(),
    onOrgChange: vi.fn(),
    offOrgChange: vi.fn(),
    findByTag: vi.fn().mockReturnValue([]),
    connectedCount: org ? 1 : 0,
    clear: vi.fn(),
    dispose: vi.fn(),
  } as unknown as OrgManager;
}

function createMockOrgRegistry(creds?: ConnectionConfig): OrgRegistry {
  return {
    getCredentials: vi.fn().mockResolvedValue(creds),
    saveOrg: vi.fn().mockResolvedValue(undefined),
    removeOrg: vi.fn().mockResolvedValue(undefined),
    loadAll: vi.fn(),
    updateOrgMetadata: vi.fn(),
  } as unknown as OrgRegistry;
}

describe('isUsableAccessToken', () => {
  it.each([
    ['a session id', '00D000000000001AAA!AQ0AQ.fake_session', true],
    // Assembled here: written whole, a token of this shape is what the secret
    // scan looks for, however fake — {"alg":"RS256"}.{"sub":"fake"}.fake.
    [
      'a JWT access token',
      ['eyJhbGciOiJSUzI1NiJ9', 'eyJzdWIiOiJmYWtlIn0', 'ZmFrZQ'].join('.'),
      true,
    ],
    [
      'the placeholder the CLI prints',
      "[REDACTED] Use 'sf org auth show-access-token' to view",
      false,
    ],
    ['the placeholder alone', '[REDACTED]', false],
    ['an empty string', '', false],
    ['nothing', undefined, false],
  ])('says whether %s can be sent as a token', (_label, token, usable) => {
    expect(isUsableAccessToken(token)).toBe(usable);
  });
});

describe('ConnectionHelper', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIdentity.mockReset();
    mockExec.mockReset();
    mockShellCall.mockReset();
    mockDirectCall.mockReset();
    resetSfReading();
    routeStartsThroughMocks();
    // Reset singleton pool and per-org circuit breakers between tests
    getConnectionPool().dispose();
    resetCircuitBreakers();
    resetConnectionValidation();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('getJsforceConnection', () => {
    it('should return a connection when credentials are valid', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);
      mockIdentity.mockResolvedValueOnce({ user_id: 'u1', username: 'admin@test.com' });

      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(conn).toBeDefined();
      expect(conn.identity).toBeDefined();
      expect(orgRegistry.getCredentials).toHaveBeenCalledWith('org-1');
    });

    it('should throw when org not found', async () => {
      const orgManager = createMockOrgManager(undefined);
      const orgRegistry = createMockOrgRegistry();

      await expect(getJsforceConnection('missing', orgRegistry, orgManager)).rejects.toThrow(
        'Org not found: missing',
      );
    });

    it('should throw when no credentials', async () => {
      const org = makeOrg();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(undefined);

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        'No credentials for org',
      );
    });

    it('should throw when accessToken is missing', async () => {
      const org = makeOrg();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(makeCreds({ accessToken: undefined }));

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        'No credentials for org',
      );
    });

    it('should refresh token when session expired', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockResolvedValueOnce({ user_id: 'u1' });

      const displayJson = JSON.stringify({
        result: { instanceUrl: 'https://test.my.salesforce.com' },
      });
      const refreshJson = JSON.stringify({ result: { accessToken: 'new-token-456' } });
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockResolvedValueOnce({ stdout: refreshJson, stderr: '' } as never);

      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(conn).toBeDefined();
      expect(orgRegistry.saveOrg).toHaveBeenCalledWith(
        org,
        expect.objectContaining({
          accessToken: 'new-token-456',
        }),
      );
    });

    it('should throw an actionable error when token refresh fails', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      // Every CLI read fails: display (tolerated), show-access-token (falls
      // through), legacy display (propagates as the recovery cause).
      mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        /^ORG_AUTH_EXPIRED: The session with "test-org" has expired.*Reconnect it on the Organizations page/,
      );
    });

    it('names the UI, not a terminal command, and marks the org expired, when the session cannot be renewed', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);

      const err = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
        (e: unknown) => e,
      );

      expect(err).toBeInstanceOf(OrgConnectionError);
      expect((err as OrgConnectionError).code).toBe('ORG_AUTH_EXPIRED');
      expect((err as OrgConnectionError).orgId).toBe('org-1');
      expect((err as OrgConnectionError).facts).toEqual({ org: 'test-org' });
      expect((err as Error).message).not.toMatch(/sf org login|Orgs page|SFDX import/);
      expect(saidBy(err)).toEqual(['expired']);
      // Its card on Organizations offers Reconnect only for an expired org.
      expect(orgManager.endSession).toHaveBeenCalledExactlyOnceWith('org-1');
    });

    it('marks it expired and offers nothing over the page when the check is the one of every org at startup', async () => {
      const orgManager = createMockOrgManager(makeOrg());
      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);

      await expect(
        getJsforceConnection('org-1', createMockOrgRegistry(makeCreds()), orgManager, {
          unasked: true,
        }),
      ).rejects.toMatchObject({ code: 'ORG_AUTH_EXPIRED' });

      expect(orgManager.updateStatus).toHaveBeenCalledExactlyOnceWith('org-1', 'expired');
      expect(orgManager.endSession).not.toHaveBeenCalled();
    });

    it('says a scratch org past its date is gone and offers no reconnect, which could never work', async () => {
      // "Reconnect" re-ran an import that leaves such an org out: the card stayed.
      const org = {
        ...makeOrg(),
        orgType: 'Scratch' as const,
        metadata: { ...makeOrg().metadata, expirationDate: '2020-01-31' },
      };
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(makeCreds());
      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);

      const err = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
        (e: unknown) => e,
      );

      expect((err as OrgConnectionError).code).toBe('SCRATCH_ORG_EXPIRED');
      expect((err as OrgConnectionError).facts).toEqual({ org: 'test-org', why: '2020-01-31' });
      expect((err as Error).message).toMatch(
        /^SCRATCH_ORG_EXPIRED: The scratch org "test-org" expired on 2020-01-31: Salesforce deletes a scratch org when it expires/,
      );
      expect((err as Error).message).not.toContain('Reconnect it');
    });

    describe('read on a command line', () => {
      beforeEach(() => {
        renewSessionsFrom('command line');
      });
      afterEach(() => {
        renewSessionsFrom('panel');
      });

      it("names sf's sign-in and the command's --resume, not a page a terminal has not", async () => {
        const org = makeOrg();
        const orgManager = createMockOrgManager(org);
        const orgRegistry = createMockOrgRegistry(makeCreds());
        mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
        mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);

        const err = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
          (e: unknown) => e,
        );

        expect((err as OrgConnectionError).code).toBe('ORG_AUTH_EXPIRED');
        expect((err as Error).message).toContain(
          'The session with "test-org" has expired and could not be renewed. Sign in to it ' +
            'again with "sf org login web --alias test-org --instance-url ' +
            'https://test.salesforce.com" (in a CI job, "sf org login jwt" or "sf org login ' +
            'sfdx-url"), then run the command again, with its --resume if it ' +
            'stopped a run part way.',
        );
        expect((err as Error).message).not.toMatch(/Organizations page|Reconnect/);
      });

      it('says a new scratch org is created with sf and named by its alias, not imported', async () => {
        const org = {
          ...makeOrg(),
          orgType: 'Scratch' as const,
          metadata: { ...makeOrg().metadata, expirationDate: '2020-01-31' },
        };
        const orgManager = createMockOrgManager(org);
        const orgRegistry = createMockOrgRegistry(makeCreds());
        mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
        mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);

        const err = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
          (e: unknown) => e,
        );

        expect((err as Error).message).toContain(
          'Create a new one ("sf org create scratch") and give its alias.',
        );
        expect((err as Error).message).not.toContain('import it');
      });
    });

    it('says what renews a session and replaces a scratch org on the surface that reads it', () => {
      expect(sessionRenewalWords('DEV', 'Developer', 'panel')).toBe(
        'Reconnect it on the Organizations page (Try Reconnect on its card).',
      );
      expect(sessionRenewalWords('DEV', 'Developer', 'command line')).toMatch(
        /^Sign in to it again with "sf org login web --alias DEV"/,
      );
      expect(sessionRenewalWords('DEV', 'Developer')).toBe(
        sessionRenewalWords('DEV', 'Developer', 'panel'),
      );
      expect(expiredScratchWords('panel')).toBe('Create a new one and import it.');
      expect(expiredScratchWords('command line')).toMatch(/sf org create scratch/);
    });

    it('says a scratch org past its date is gone when Salesforce answers HTTP 420, not an auth error', async () => {
      // What an expired scratch org answered on 2026-11-13: an HTML page under
      // HTTP 420, which is no authentication error, and the user read only that.
      const org = {
        ...makeOrg(),
        orgType: 'Scratch' as const,
        metadata: { ...makeOrg().metadata, expirationDate: '2020-01-31' },
      };
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(makeCreds());
      mockIdentity.mockRejectedValueOnce(
        new Error('HTTP response contains html content.\nHTTP status code: 420.'),
      );

      const err = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
        (e: unknown) => e,
      );

      expect((err as OrgConnectionError).code).toBe('SCRATCH_ORG_EXPIRED');
      expect((err as OrgConnectionError).facts).toEqual({ org: 'test-org', why: '2020-01-31' });
      expect((err as Error).message).toMatch(
        /The scratch org "test-org" expired on 2020-01-31: .*no reconnect brings it back/,
      );
      expect(orgManager.updateStatus).toHaveBeenCalledWith('org-1', 'expired');
      expect(mockCliInvoker).not.toHaveBeenCalled();
    });

    it('never takes the placeholder sf org display prints for a token', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      // What CLI 2.150 answers: display hides the token, and show-access-token
      // fails when the session cannot be refreshed.
      const displayJson = JSON.stringify({
        status: 0,
        result: {
          instanceUrl: 'https://test.my.salesforce.com',
          accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view",
        },
      });
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockRejectedValueOnce(new Error('Command failed: sf org auth show-access-token') as never)
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never);

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        /^ORG_AUTH_EXPIRED: The session with "test-org".*Neither "sf org auth show-access-token" nor "sf org display" returned an access token/,
      );
      // No identity call is spent on the placeholder, and nothing is saved.
      expect(mockIdentity).toHaveBeenCalledTimes(1);
      expect(orgRegistry.saveOrg).not.toHaveBeenCalled();
    });

    it('should reject malicious usernames to prevent command injection', async () => {
      const maliciousUsername = 'admin@test.com; rm -rf /';
      const org = makeOrg({ username: maliciousUsername });
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        'Invalid username format',
      );
    });

    it('should invoke the SF CLI with the validated username', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));

      const displayJson = JSON.stringify({
        result: { instanceUrl: 'https://test.my.salesforce.com' },
      });
      const tokenJson = JSON.stringify({ result: { accessToken: 'new-token' } });
      // Refresh now performs TWO CLI reads: display for the current URL, then
      // show-access-token for the live token.
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockResolvedValueOnce({ stdout: tokenJson, stderr: '' } as never);

      await getJsforceConnection('org-1', orgRegistry, orgManager);

      if (process.platform === 'win32') {
        // Windows: shell-based exec with double-quoted username (regex-validated upstream)
        expect(mockShellCall).toHaveBeenCalledWith(
          expect.stringContaining('sf org display -u "admin@test.com" --json'),
          expect.objectContaining({ maxBuffer: expect.any(Number) }),
        );
        expect(mockShellCall).toHaveBeenCalledWith(
          expect.stringContaining('sf org auth show-access-token -o "admin@test.com" --json'),
          expect.objectContaining({ maxBuffer: expect.any(Number) }),
        );
      } else {
        // POSIX: argv-as-array execFile — no shell, no interpolation
        expect(mockDirectCall).toHaveBeenCalledWith(
          'sf',
          ['org', 'display', '-u', 'admin@test.com', '--json'],
          expect.objectContaining({ maxBuffer: expect.any(Number) }),
        );
        expect(mockDirectCall).toHaveBeenCalledWith(
          'sf',
          ['org', 'auth', 'show-access-token', '-o', 'admin@test.com', '--json'],
          expect.objectContaining({ maxBuffer: expect.any(Number) }),
        );
      }
    });

    it('should throw on non-session errors without attempting refresh', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(new Error('NETWORK_ERROR'));

      const failure = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
        (err: unknown) => err as Error,
      );
      expect((failure as Error).message).toBe('Connection failed for "test-org": NETWORK_ERROR');
      expect(saidBy(failure)).toEqual(['failed']);
      expect(mockExec).not.toHaveBeenCalled();
    });

    it.each([
      ['its session is checked', () => undefined],
      [
        'the renewed session is checked',
        () => {
          const fresh = JSON.stringify({ result: { accessToken: 'new-token' } });
          mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
          mockCliInvoker
            .mockResolvedValueOnce({ stdout: fresh, stderr: '' } as never)
            .mockResolvedValueOnce({ stdout: fresh, stderr: '' } as never);
        },
      ],
    ])(
      'names the proxy that refused the call as %s, under its code, and marks nothing expired',
      async (_when, before) => {
        const orgManager = createMockOrgManager(makeOrg());
        const orgRegistry = createMockOrgRegistry(makeCreds());
        before();
        mockIdentity.mockRejectedValueOnce(
          refusedByProxy(403, 'acme.my.salesforce.com', undefined),
        );

        const failure = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
          (err: unknown) => err,
        );

        expect(saidBy(failure)).toEqual([
          'notReached',
          'runNotes.connection.refused.whole',
          'runNotes.connection.fix.allow',
        ]);
        expect(failure).toBeInstanceOf(OrgConnectionError);
        expect(failure).toMatchObject({
          code: 'PROXY_REFUSED',
          message: expect.stringMatching(
            /^PROXY_REFUSED: "test-org" was not reached\. The proxy this machine goes through refused the call to acme\.my\.salesforce\.com \(HTTP 403 Forbidden\)\. Ask whoever runs/,
          ) as unknown,
        });
        expect(orgManager.updateStatus).not.toHaveBeenCalled();
        expect(orgManager.endSession).not.toHaveBeenCalled();
      },
    );

    it('says what to do about a network that is down, for whoever words the failure again', async () => {
      mockIdentity.mockRejectedValueOnce(
        new OrgNotReachedError('acme could not be reached.', 'Check the network.', {
          code: 'ENOTFOUND',
        }),
      );

      const failure = await getJsforceConnection(
        'org-1',
        createMockOrgRegistry(makeCreds()),
        createMockOrgManager(makeOrg()),
      ).catch((err: unknown) => err as Error);

      expect((failure as Error).message).toBe(
        'ORG_NOT_REACHED: Connection failed for "test-org": acme could not be reached. Check the network.',
      );
      expect(orgNotReachedOf(failure)?.fix).toBe('Check the network.');
    });

    it.each([
      [
        'a certificate this machine does not know',
        () => tlsNotOpened({ code: 'CERTIFICATE_NOT_TRUSTED', system: 'CERT_UNTRUSTED' }, 'acme'),
        'CERTIFICATE_NOT_TRUSTED',
        { org: 'test-org', why: 'CERT_UNTRUSTED' },
      ],
      [
        'a host no DNS knows',
        () => new Error('getaddrinfo ENOTFOUND acme.example'),
        'ORG_NOT_REACHED',
        { org: 'test-org', why: 'ENOTFOUND' },
      ],
      [
        'the maintenance of Salesforce',
        () => Object.assign(new Error('HTTP 503'), { errorCode: 'ERROR_HTTP_503' }),
        'ORG_UNAVAILABLE',
        { org: 'test-org', status: 503 },
      ],
      [
        'an address with no org, of a sandbox being refreshed',
        () => Object.assign(new Error('HTTP 404'), { errorCode: 'ERROR_HTTP_404' }),
        'ORG_ADDRESS_EMPTY',
        { org: 'test-org', status: 404 },
      ],
    ])(
      'gives the panel the code and the facts it words %s by, and leaves the login alone',
      async (_what, thrown, code, facts) => {
        const orgManager = createMockOrgManager(makeOrg());
        mockIdentity.mockRejectedValueOnce(thrown());

        const failure = await getJsforceConnection(
          'org-1',
          createMockOrgRegistry(makeCreds()),
          orgManager,
        ).catch((err: unknown) => err);

        expect(failure).toBeInstanceOf(OrgConnectionError);
        expect(failure).toMatchObject({ code, orgId: 'org-1', facts });
        expect(orgManager.updateStatus).not.toHaveBeenCalled();
        expect(orgManager.endSession).not.toHaveBeenCalled();
      },
    );

    it('says the certificate, and not a login that ended, where sf meets it as it renews the session', async () => {
      const orgManager = createMockOrgManager(makeOrg());
      const shown = JSON.stringify({ result: { instanceUrl: 'https://test.my.salesforce.com' } });
      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: shown, stderr: '' } as never)
        .mockRejectedValueOnce(
          new Error(
            'request to https://test.my.salesforce.com/ failed, reason: self-signed certificate in ' +
              'certificate chain; if the root CA is installed locally, try running Node.js with ' +
              '--use-system-ca',
          ) as never,
        );

      const failure = await getJsforceConnection(
        'org-1',
        createMockOrgRegistry(makeCreds()),
        orgManager,
      ).catch((err: unknown) => err as Error);

      expect(failure).toMatchObject({
        code: 'CERTIFICATE_NOT_TRUSTED',
        facts: { org: 'test-org', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
      });
      expect((failure as Error).message).toMatch(
        /^CERTIFICATE_NOT_TRUSTED: "test-org" was not reached\. The certificate presented for .*NODE_EXTRA_CA_CERTS/,
      );
      expect((failure as Error).message).not.toMatch(/use-system-ca|Reconnect/);
      expect(orgManager.updateStatus).not.toHaveBeenCalled();
      expect(orgManager.endSession).not.toHaveBeenCalled();
    });

    /** What is told of a write whose connection could not be had, each time it is asked for. */
    const leftByWrites = async (times: number, org = makeOrg()): Promise<unknown[]> => {
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(makeCreds());
      const left: unknown[] = [];
      for (let asked = 0; asked < times; asked++) {
        left.push(
          await getJsforceConnection('org-1', orgRegistry, orgManager).then(
            () => 'connected',
            whatTheWriteLeft,
          ),
        );
      }
      return left;
    };

    it.each([
      [
        'the network breaks',
        Object.assign(new Error('request to https://acme failed, reason: socket hang up'), {
          code: 'ECONNRESET',
        }),
      ],
      ['a proxy refuses', refusedByProxy(502, 'acme.my.salesforce.com', undefined)],
    ])(
      'says that the org never had a write whose session check %s, nor one asked for just after three of them',
      async (_what, failure) => {
        mockIdentity.mockRejectedValue(failure);
        expect(await leftByWrites(4)).toEqual(Array(4).fill('not-received'));
        expect(mockIdentity).toHaveBeenCalledTimes(3);
      },
    );

    it('says that the org never had a write whose session ended, or whose scratch org is gone', async () => {
      mockIdentity.mockRejectedValue(new Error('INVALID_SESSION_ID'));
      mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);
      expect(await leftByWrites(1)).toEqual(['not-received']);
      const gone = makeOrg({
        orgType: 'Scratch',
        metadata: { ...makeOrg().metadata, expirationDate: '2020-01-31' },
      });
      expect(await leftByWrites(1, gone)).toEqual(['not-received']);
    });

    it('should recover from INVALID_AUTH_HEADER (HTTP 401) via a single CLI refresh', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      // Real-world shape from the reported incident: HTTP 401, token expired.
      const unauthorized = Object.assign(new Error('Unauthorized'), {
        statusCode: 401,
        errorCode: 'INVALID_AUTH_HEADER',
      });
      mockIdentity.mockRejectedValueOnce(unauthorized).mockResolvedValueOnce({ user_id: 'u1' });

      const displayJson = JSON.stringify({
        result: { instanceUrl: 'https://test.my.salesforce.com' },
      });
      const refreshJson = JSON.stringify({ result: { accessToken: 'new-token-789' } });
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockResolvedValueOnce({ stdout: refreshJson, stderr: '' } as never);

      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(conn).toBeDefined();
      // One refresh attempt = two CLI reads (URL via display, live token via
      // show-access-token), and exactly one retry of the validation call.
      expect(mockCliInvoker).toHaveBeenCalledTimes(2);
      expect(mockIdentity).toHaveBeenCalledTimes(2);
      // Refreshed token persisted back to the vault.
      expect(orgRegistry.saveOrg).toHaveBeenCalledWith(
        org,
        expect.objectContaining({ accessToken: 'new-token-789' }),
      );
    });

    it('should throw an actionable error when the 401 refresh fails', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(
        Object.assign(new Error('Unauthorized'), { statusCode: 401 }),
      );
      // Every CLI read fails (display tolerated, show-access-token fails,
      // legacy display fails).
      mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        /^ORG_AUTH_EXPIRED: The session with "test-org" has expired.*Reconnect it on the Organizations page/,
      );
      expect(mockCliInvoker).toHaveBeenCalled();
    });

    /** What sf 2.159 answers when it cannot renew a session: exit 0, the token it had stored, and a warning. */
    const sfCouldNotRenew = (): void => {
      const said = (result: Record<string, string>, warning: string) =>
        ({
          stdout: JSON.stringify({ status: 0, result, warnings: [warning] }),
          stderr: '',
        }) as never;
      mockCliInvoker
        .mockResolvedValueOnce(
          said({ instanceUrl: 'https://test.my.salesforce.com' }, 'unable to refresh auth for org'),
        )
        .mockResolvedValueOnce(
          said(
            { accessToken: 'token-123' },
            'Unable to refresh auth for org. Access token may be stale.',
          ),
        );
    };

    it.each([
      [
        'sf renews the session, which it says in a warning only',
        () => {
          mockIdentity
            .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
            .mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND test.example'));
          sfCouldNotRenew();
        },
      ],
      [
        'sf reads the token',
        () => {
          const shown = JSON.stringify({
            result: { instanceUrl: 'https://test.my.salesforce.com' },
          });
          mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
          mockCliInvoker
            .mockResolvedValueOnce({ stdout: shown, stderr: '' } as never)
            .mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND test.example') as never);
        },
      ],
      [
        'the renewed session is checked',
        () => {
          const fresh = JSON.stringify({ result: { accessToken: 'new-token' } });
          mockIdentity
            .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
            .mockRejectedValueOnce(new Error('connect ETIMEDOUT 203.0.113.1:443'));
          mockCliInvoker
            .mockResolvedValueOnce({ stdout: fresh, stderr: '' } as never)
            .mockResolvedValueOnce({ stdout: fresh, stderr: '' } as never);
        },
      ],
    ])(
      'says the network failed, and does not mark the org expired, when it fails as %s',
      async (_when, failing) => {
        const orgManager = createMockOrgManager(makeOrg());
        const orgRegistry = createMockOrgRegistry(makeCreds());
        failing();

        const failure = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
          (err: unknown) => err as Error,
        );

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toMatch(
          /^ORG_NOT_REACHED: Connection failed for "test-org": .*(ENOTFOUND|ETIMEDOUT)/,
        );
        expect(orgManager.updateStatus).not.toHaveBeenCalled();
        expect(orgManager.endSession).not.toHaveBeenCalled();
        // The display is not read again for a token it would not give either.
        expect(mockCliInvoker).toHaveBeenCalledTimes(2);
      },
    );

    it('marks the org expired when it refuses again the session sf could not renew, and says to try again first: sf does not say whether the login ended or the network failed', async () => {
      const orgManager = createMockOrgManager(makeOrg());
      const orgRegistry = createMockOrgRegistry(makeCreds());
      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      sfCouldNotRenew();

      const failure = await getJsforceConnection('org-1', orgRegistry, orgManager).catch(
        (err: unknown) => err as Error,
      );

      expect(failure).toBeInstanceOf(OrgConnectionError);
      expect((failure as Error).message).toBe(
        'ORG_AUTH_EXPIRED: The session with "test-org" has expired and could not be renewed: ' +
          'its login has ended, or sf did not reach Salesforce. Try again first. If it still ' +
          'fails: Reconnect it on the Organizations page (Try Reconnect on its card). (cause: ' +
          'INVALID_SESSION_ID)',
      );
      expect(saidBy(failure)).toEqual(['expiredOrUnreached']);
      expect(orgManager.endSession).toHaveBeenCalledExactlyOnceWith('org-1');
      expect(mockIdentity).toHaveBeenCalledTimes(2);
      expect(orgRegistry.saveOrg).not.toHaveBeenCalled();
    });

    it('says a scratch org past its date is gone, though the network failed as its session was renewed', async () => {
      const org = {
        ...makeOrg(),
        orgType: 'Scratch' as const,
        metadata: { ...makeOrg().metadata, expirationDate: '2020-01-31' },
      };
      const orgManager = createMockOrgManager(org);
      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND test.example'));
      sfCouldNotRenew();

      const failure = await getJsforceConnection(
        'org-1',
        createMockOrgRegistry(makeCreds()),
        orgManager,
      ).catch((err: unknown) => err);
      expect(failure).toMatchObject({ code: 'SCRATCH_ORG_EXPIRED' });
      expect(saidBy(failure)).toEqual(['scratchExpired']);
      expect(orgManager.updateStatus).toHaveBeenCalledWith('org-1', 'expired');
    });

    it('should throw an actionable error when the refreshed token is still rejected', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      // Initial validation AND the single retry both reject — no second refresh.
      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      const displayJson = JSON.stringify({
        result: { instanceUrl: 'https://test.my.salesforce.com' },
      });
      const refreshJson = JSON.stringify({ result: { accessToken: 'still-bad-token' } });
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockResolvedValueOnce({ stdout: refreshJson, stderr: '' } as never);

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        /^ORG_AUTH_EXPIRED: The session with "test-org" has expired.*Reconnect it on the Organizations page/,
      );
      expect(mockCliInvoker).toHaveBeenCalledTimes(2);
      expect(mockIdentity).toHaveBeenCalledTimes(2);
    });

    it('should not retry non-auth HTTP errors (500)', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(
        Object.assign(new Error('Internal Server Error'), { statusCode: 500 }),
      );

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        'Connection failed for "test-org": Internal Server Error',
      );
      expect(mockCliInvoker).not.toHaveBeenCalled();
      expect(mockIdentity).toHaveBeenCalledTimes(1);
    });

    it('should bail out with a precise cause when the CLI hands back the same stale token', async () => {
      const org = makeOrg();
      const creds = makeCreds(); // vault token: 'token-123'
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      // CLI store holds the SAME expired token (no usable refresh token) —
      // retrying with it would fail identically and persisting it would
      // overwrite the vault with a known-bad token.
      const displayJson = JSON.stringify({
        result: { instanceUrl: 'https://test.my.salesforce.com' },
      });
      const refreshJson = JSON.stringify({ result: { accessToken: 'token-123' } });
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockResolvedValueOnce({ stdout: refreshJson, stderr: '' } as never);

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        /sf CLI token store is stale too/,
      );
      // No pointless identity retry with the identical token, no vault write.
      expect(mockIdentity).toHaveBeenCalledTimes(1);
      expect(orgRegistry.saveOrg).not.toHaveBeenCalled();
    });

    it('should not persist a refreshed token that fails validation', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      const displayJson = JSON.stringify({
        result: { instanceUrl: 'https://test.my.salesforce.com' },
      });
      const refreshJson = JSON.stringify({ result: { accessToken: 'still-bad-token' } });
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockResolvedValueOnce({ stdout: refreshJson, stderr: '' } as never);

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        /^ORG_AUTH_EXPIRED: The session with "test-org"/,
      );
      // Persist happens only AFTER the new token is validated.
      expect(orgRegistry.saveOrg).not.toHaveBeenCalled();
    });

    describe('an org disconnected while it is being connected to', () => {
      /** The two stores a disconnect empties, and the disconnect as the panel does it. */
      function connectedStores(): {
        orgManager: OrgManager;
        orgRegistry: OrgRegistry;
        kept: () => { listed: boolean; token: string | undefined; pooled: boolean };
        disconnect: () => Promise<void>;
      } {
        let listed: SalesforceOrg | undefined = makeOrg();
        let stored: ConnectionConfig | undefined = makeCreds();
        const orgManager = {
          ...createMockOrgManager(),
          getOrg: () => listed,
        } as unknown as OrgManager;
        const removeOrg = vi.fn(async () => {
          stored = undefined;
          await Promise.resolve();
          listed = undefined;
        });
        const orgRegistry = {
          ...createMockOrgRegistry(),
          getCredentials: () => Promise.resolve(stored),
          saveOrg: vi.fn(async (org: SalesforceOrg, creds: ConnectionConfig) => {
            listed = org;
            await Promise.resolve();
            stored = creds;
          }),
          removeOrg,
        } as unknown as OrgRegistry;
        return {
          orgManager,
          orgRegistry,
          kept: () => ({
            listed: listed !== undefined,
            token: stored?.accessToken,
            pooled: getConnectionPool().get('org-1' as UUID) !== undefined,
          }),
          disconnect: async () => {
            getConnectionPool().remove('org-1' as UUID);
            await removeOrg();
          },
        };
      }

      const NOTHING = { listed: false, token: undefined, pooled: false };

      it('stays disconnected when its session was being renewed', async () => {
        const { orgManager, orgRegistry, kept, disconnect } = connectedStores();
        mockIdentity
          .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
          .mockImplementationOnce(async () => {
            await disconnect();
            return { user_id: 'u1' };
          });
        mockCliInvoker
          .mockResolvedValueOnce({ stdout: '{"result":{}}', stderr: '' } as never)
          .mockResolvedValueOnce({
            stdout: JSON.stringify({ result: { accessToken: 'fresh-token' } }),
            stderr: '',
          } as never);

        await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
          '"test-org" was disconnected while SandForge was connecting to it.',
        );

        expect(kept()).toEqual(NOTHING);
        expect(getCircuitBreaker('org-1').getState()).toBe('closed');
        expect(orgManager.updateStatus).not.toHaveBeenCalled();
        expect(orgManager.endSession).not.toHaveBeenCalled();
      });

      it('stays disconnected when the renewed token was being stored', async () => {
        const { orgManager, orgRegistry, kept, disconnect } = connectedStores();
        const save = orgRegistry.saveOrg.bind(orgRegistry);
        orgRegistry.saveOrg = async (org, creds) => {
          const saving = save(org, creds);
          await disconnect();
          await saving;
        };
        mockIdentity
          .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
          .mockResolvedValueOnce({ user_id: 'u1' });
        mockCliInvoker
          .mockResolvedValueOnce({ stdout: '{"result":{}}', stderr: '' } as never)
          .mockResolvedValueOnce({
            stdout: JSON.stringify({ result: { accessToken: 'fresh-token' } }),
            stderr: '',
          } as never);

        await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
          /was disconnected while/,
        );
        expect(kept()).toEqual(NOTHING);
      });

      it('leaves no session in the pool when its check was still running', async () => {
        const { orgManager, orgRegistry, kept, disconnect } = connectedStores();
        mockIdentity.mockImplementationOnce(async () => {
          await disconnect();
          return { user_id: 'u1' };
        });

        await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
          /was disconnected while/,
        );
        expect(kept()).toEqual(NOTHING);
      });
    });

    it('should adopt the CLI instanceUrl when it moved (sandbox refresh / My Domain change)', async () => {
      const org = makeOrg();
      const creds = makeCreds(); // instanceUrl: https://test.my.salesforce.com
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID')).mockResolvedValueOnce({
        user_id: 'u1',
      });
      // CLI reports the org on a NEW instance (display) with a fresh token
      // (show-access-token).
      const displayJson = JSON.stringify({
        result: { instanceUrl: 'https://new--refreshed.sandbox.my.salesforce.com' },
      });
      const tokenJson = JSON.stringify({ result: { accessToken: 'fresh-token' } });
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockResolvedValueOnce({ stdout: tokenJson, stderr: '' } as never);

      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(conn).toBeDefined();
      // Persisted with the CLI's current instanceUrl, not the stale one.
      expect(orgRegistry.saveOrg).toHaveBeenCalledWith(
        org,
        expect.objectContaining({
          accessToken: 'fresh-token',
          instanceUrl: 'https://new--refreshed.sandbox.my.salesforce.com',
        }),
      );
    });

    it('should retry on the CLI instanceUrl even when the token is unchanged (URL moved, session valid there)', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      // The stored token fails on the STORED (stale) instance URL…
      mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID')).mockResolvedValueOnce({
        user_id: 'u1',
      });
      // …but the CLI says the org now lives elsewhere — the same token is
      // valid on the new instance. Must NOT be mistaken for a stale CLI store.
      const displayJson = JSON.stringify({
        result: { instanceUrl: 'https://newdomain.my.salesforce.com' },
      });
      const tokenJson = JSON.stringify({ result: { accessToken: 'token-123' } });
      mockCliInvoker
        .mockResolvedValueOnce({ stdout: displayJson, stderr: '' } as never)
        .mockResolvedValueOnce({ stdout: tokenJson, stderr: '' } as never);

      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(conn).toBeDefined();
      expect(mockIdentity).toHaveBeenCalledTimes(2);
      expect(orgRegistry.saveOrg).toHaveBeenCalledWith(
        org,
        expect.objectContaining({ instanceUrl: 'https://newdomain.my.salesforce.com' }),
      );
    });
  });

  describe('bounded waits', () => {
    it('gives up on an identity check that never answers and counts it as a breaker failure', async () => {
      vi.useFakeTimers();
      const org = makeOrg();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(makeCreds());
      mockIdentity.mockReturnValueOnce(new Promise(() => undefined));

      const pending = getJsforceConnection('org-1', orgRegistry, orgManager);
      const settled = pending.then(
        () => undefined,
        (err: unknown) => err,
      );
      await vi.waitFor(() => expect(mockIdentity).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(60_000);

      const err = await settled;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/Connection failed for "test-org".*did not answer/);
      expect(getCircuitBreaker('org-1').getFailureCount()).toBe(1);
    });

    it('gives up on a refreshed identity check that never answers and counts it as a breaker failure', async () => {
      vi.useFakeTimers();
      const org = makeOrg();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(makeCreds());
      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockReturnValueOnce(new Promise(() => undefined));
      mockCliInvoker
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ result: { instanceUrl: 'https://test.my.salesforce.com' } }),
          stderr: '',
        } as never)
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ result: { accessToken: 'fresh-token' } }),
          stderr: '',
        } as never);

      const settled = getJsforceConnection('org-1', orgRegistry, orgManager).then(
        () => undefined,
        (err: unknown) => err,
      );
      await vi.waitFor(() => expect(mockIdentity).toHaveBeenCalledTimes(2));
      await vi.advanceTimersByTimeAsync(60_000);

      const err = await settled;
      // Unanswered, as the first check is: it says nothing of the login.
      expect((err as Error).message).toMatch(
        /^ORG_NOT_REACHED: Connection failed for "test-org": .*did not answer/,
      );
      expect(orgManager.updateStatus).not.toHaveBeenCalled();
      expect(orgManager.endSession).not.toHaveBeenCalled();
      expect(orgRegistry.saveOrg).not.toHaveBeenCalled();
      expect(getCircuitBreaker('org-1').getFailureCount()).toBe(1);
    });

    it('bounds every SF CLI call with a timeout, so a hung sf process is killed', async () => {
      const org = makeOrg();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(makeCreds());
      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockResolvedValueOnce({ user_id: 'u1' });
      mockCliInvoker
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ result: { instanceUrl: 'https://test.my.salesforce.com' } }),
          stderr: '',
        } as never)
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ result: { accessToken: 'fresh-token' } }),
          stderr: '',
        } as never);

      await getJsforceConnection('org-1', orgRegistry, orgManager);

      const calls = mockCliInvoker.mock.calls;
      expect(calls.length).toBe(2);
      for (const call of calls) {
        const opts = call[call.length - 1] as { timeout?: unknown };
        // On Windows the run is stopped by its process tree, as the next test holds it.
        expect(opts.timeout).toEqual(process.platform === 'win32' ? undefined : 45_000);
      }
    });

    it('stops waiting on a Windows sf call that never answers and kills its process tree', async () => {
      vi.useFakeTimers();
      const platform = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { value: 'win32' });
      try {
        const org = makeOrg();
        const orgManager = createMockOrgManager(org);
        const orgRegistry = createMockOrgRegistry(makeCreds());
        mockIdentity.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
        // The shell exits but sf's own child keeps the pipe open: exec never
        // calls back, and a promise over it never settles either.
        mockExec.mockImplementation((() =>
          Object.assign(new Promise<never>(() => undefined), { pid: ANOTHER_PID })) as never);

        let outcome: unknown = 'pending';
        void getJsforceConnection('org-1', orgRegistry, orgManager).then(
          () => {
            outcome = 'resolved';
          },
          (err: unknown) => {
            outcome = err;
          },
        );
        await vi.waitFor(() => expect(mockExec).toHaveBeenCalledTimes(1));

        await vi.advanceTimersByTimeAsync(44_000);
        expect(outcome).toBe('pending');
        expect(mockExecFile).not.toHaveBeenCalled();

        // Its limit, then the two seconds a taskkill that says nothing is given.
        await vi.advanceTimersByTimeAsync(1_000);
        expect(mockExecFile).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(outcome).toBeInstanceOf(Error);
        expect((outcome as Error).message).toMatch(
          /^ORG_AUTH_EXPIRED: The session with "test-org".*sf did not answer within 45 s — check the Salesforce CLI/,
        );
        // A hung sf is not run again for the two remaining reads.
        expect(mockExec).toHaveBeenCalledTimes(1);
        expect(mockExecFile).toHaveBeenCalledWith(
          expect.stringMatching(/\\System32\\taskkill\.exe$/),
          ['/pid', String(ANOTHER_PID), '/T', '/F'],
          expect.anything(),
          expect.any(Function),
        );
      } finally {
        if (platform) Object.defineProperty(process, 'platform', platform);
      }
    });
  });

  describe('pooled connection expiry', () => {
    it('serves a recently validated pooled connection without calling identity() again', async () => {
      vi.useFakeTimers();
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);
      mockIdentity.mockResolvedValue({ user_id: 'u1' });

      await getJsforceConnection('org-1', orgRegistry, orgManager);
      vi.advanceTimersByTime(60_000);
      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(conn).toBeDefined();
      // Still inside the revalidation window: the pool hit stands, no extra
      // round-trip. (Guards against over-correcting into per-call auth.)
      expect(mockIdentity).toHaveBeenCalledTimes(1);
    });

    it('re-validates a pooled connection once its validation window has elapsed', async () => {
      vi.useFakeTimers();
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);
      mockIdentity.mockResolvedValue({ user_id: 'u1' });

      await getJsforceConnection('org-1', orgRegistry, orgManager);
      // Past POOL_REVALIDATE_AFTER_MS (5 min): the pooled entry has expired.
      vi.advanceTimersByTime(6 * 60_000);
      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(conn).toBeDefined();
      expect(mockIdentity).toHaveBeenCalledTimes(2);
    });

    it('refreshes the token of a pooled connection whose session expired mid-session', async () => {
      vi.useFakeTimers();
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      // First call validates and pools the connection.
      mockIdentity.mockResolvedValueOnce({ user_id: 'u1' });
      await getJsforceConnection('org-1', orgRegistry, orgManager);

      // The session dies while the pooled entry sits there. Past the window,
      // the next call must notice — instead of handing back the dead token
      // until the VS Code window is reloaded.
      vi.advanceTimersByTime(6 * 60_000);
      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockResolvedValueOnce({ user_id: 'u1' });
      mockCliInvoker
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ result: { instanceUrl: 'https://test.my.salesforce.com' } }),
          stderr: '',
        } as never)
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ result: { accessToken: 'pool-refreshed-token' } }),
          stderr: '',
        } as never);

      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(conn).toBeDefined();
      expect(orgRegistry.saveOrg).toHaveBeenCalledWith(
        org,
        expect.objectContaining({ accessToken: 'pool-refreshed-token' }),
      );
    });
  });

  describe('circuit breaker (per-org)', () => {
    it('returns the same breaker per org and distinct breakers across orgs', () => {
      expect(getCircuitBreaker('org-1')).toBe(getCircuitBreaker('org-1'));
      expect(getCircuitBreaker('org-1')).not.toBe(getCircuitBreaker('org-2'));
    });

    it('keeps an open breaker for one org from blocking other orgs', async () => {
      const org1 = makeOrg({ id: 'org-1', alias: 'org-one' });
      const org2 = makeOrg({ id: 'org-2', alias: 'org-two' });
      const creds = makeCreds();

      // Trip org-1's breaker (failureThreshold = 3)
      mockIdentity.mockRejectedValue(new Error('NETWORK_ERROR'));
      for (let i = 0; i < 3; i++) {
        await expect(
          getJsforceConnection('org-1', createMockOrgRegistry(creds), createMockOrgManager(org1)),
        ).rejects.toThrow('Connection failed');
      }
      expect(getCircuitBreaker('org-1').getState()).toBe('open');

      // org-1 is now blocked...
      const blocked = await getJsforceConnection(
        'org-1',
        createMockOrgRegistry(creds),
        createMockOrgManager(org1),
      ).catch((err: unknown) => err);
      expect((blocked as Error).message).toMatch(/^ORG_TEMPORARILY_UNREACHABLE: /);
      expect(saidBy(blocked)).toEqual(['waits']);

      // ...but org-2 still connects on its own breaker
      mockIdentity.mockResolvedValueOnce({ user_id: 'u2' });
      const conn = await getJsforceConnection(
        'org-2',
        createMockOrgRegistry(creds),
        createMockOrgManager(org2),
      );
      expect(conn).toBeDefined();
      expect(getCircuitBreaker('org-2').getState()).toBe('closed');
    });

    it('releases the half-open permit on failure so the breaker recovers instead of locking out forever', async () => {
      vi.useFakeTimers();
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      // Trip the breaker: 3 consecutive failures
      mockIdentity.mockRejectedValue(new Error('NETWORK_ERROR'));
      for (let i = 0; i < 3; i++) {
        await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
          'Connection failed',
        );
      }
      const breaker = getCircuitBreaker('org-1');
      expect(breaker.getState()).toBe('open');

      // Cooldown elapses -> half-open; the probe fails and re-opens the breaker.
      vi.advanceTimersByTime(31_000);
      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        'Connection failed',
      );
      expect(breaker.getState()).toBe('open');

      // Cooldown elapses again. The permit from the previous half-open probe
      // must have been released (finally block) — otherwise canExecute() stays
      // false forever and this call would throw ORG_TEMPORARILY_UNREACHABLE.
      vi.advanceTimersByTime(31_000);
      mockIdentity.mockResolvedValueOnce({ user_id: 'u1' });
      const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);
      expect(conn).toBeDefined();
      expect(breaker.getState()).toBe('closed');
    });

    it('does not count an auth failure recovered by refresh towards the breaker threshold', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      // Three full cycles of: auth rejection -> CLI refresh -> successful retry.
      // (failureThreshold = 3 — had these counted as failures, the breaker
      // would now be open.)
      for (let i = 0; i < 3; i++) {
        mockIdentity
          .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
          .mockResolvedValueOnce({ user_id: 'u1' });
        // Two CLI reads per refresh: display (URL) then show-access-token.
        mockCliInvoker
          .mockResolvedValueOnce({
            stdout: JSON.stringify({ result: { instanceUrl: 'https://test.my.salesforce.com' } }),
            stderr: '',
          } as never)
          .mockResolvedValueOnce({
            stdout: JSON.stringify({ result: { accessToken: `refreshed-token-${i}` } }),
            stderr: '',
          } as never);

        const conn = await getJsforceConnection('org-1', orgRegistry, orgManager);
        expect(conn).toBeDefined();
      }

      const breaker = getCircuitBreaker('org-1');
      expect(breaker.getState()).toBe('closed');
      expect(breaker.getFailureCount()).toBe(0);
    });

    it('counts a failed auth recovery as a breaker failure, and says the session, not the pause', async () => {
      const org = makeOrg();
      const creds = makeCreds();
      const orgManager = createMockOrgManager(org);
      const orgRegistry = createMockOrgRegistry(creds);

      mockIdentity.mockRejectedValue(new Error('INVALID_SESSION_ID'));
      // One CLI rejection per attempt.
      for (let i = 0; i < 3; i++) {
        mockCliInvoker.mockRejectedValueOnce(new Error('sf not found') as never);
        await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
          'ORG_AUTH_EXPIRED: The session with "test-org" has expired',
        );
      }

      expect(getCircuitBreaker('org-1').getState()).toBe('open');
      // "Try again in a minute" had the reader wait for an org that never would answer.
      const [checks, renewals] = [mockIdentity, mockCliInvoker].map((of) => of.mock.calls.length);
      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toMatchObject({
        code: 'ORG_AUTH_EXPIRED',
        orgId: 'org-1',
        facts: { org: 'test-org' },
        message: expect.stringMatching(
          /^ORG_AUTH_EXPIRED: The session with "test-org" has expired and could not be renewed\. .*Reconnect/,
        ) as unknown,
      });
      expect(mockIdentity).toHaveBeenCalledTimes(checks);
      expect(mockCliInvoker).toHaveBeenCalledTimes(renewals);
    });

    /** Three checks of org-1 that fail as `thrown` does, which has it left alone. */
    async function leftAlone(
      thrown: () => Error,
      orgRegistry: OrgRegistry,
      orgManager: OrgManager,
    ): Promise<void> {
      for (let i = 0; i < 3; i++) {
        mockIdentity.mockRejectedValueOnce(thrown());
        await getJsforceConnection('org-1', orgRegistry, orgManager).catch(() => undefined);
      }
      expect(getCircuitBreaker('org-1').getState()).toBe('open');
    }

    it('connects at once on the session its Reconnect stored, without the pause', async () => {
      mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);
      const orgManager = createMockOrgManager(makeOrg());
      await leftAlone(
        () => new Error('INVALID_SESSION_ID'),
        createMockOrgRegistry(makeCreds()),
        orgManager,
      );

      mockIdentity.mockResolvedValueOnce({ user_id: 'u1' });
      const renewed = createMockOrgRegistry(makeCreds({ accessToken: 'signed-in-again' }));
      await expect(getJsforceConnection('org-1', renewed, orgManager)).resolves.toBeDefined();
      expect(getCircuitBreaker('org-1').getState()).toBe('closed');
    });

    it('says the refusal of a proxy again, which an account is locked by when asked too often', async () => {
      const [orgRegistry, orgManager] = [
        createMockOrgRegistry(makeCreds()),
        createMockOrgManager(makeOrg()),
      ];
      const refused = () => refusedByProxy(407, 'acme.my.salesforce.com', undefined);
      await leftAlone(refused, orgRegistry, orgManager);

      const checks = mockIdentity.mock.calls.length;
      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toMatchObject({
        code: 'PROXY_REFUSED',
        facts: { org: 'test-org', status: 407 },
      });
      expect(mockIdentity).toHaveBeenCalledTimes(checks);
    });

    it.each([
      [
        'a certificate refused',
        () => tlsNotOpened({ code: 'CERTIFICATE_NOT_TRUSTED', system: 'CERT_UNTRUSTED' }, 'acme'),
        'CERTIFICATE_NOT_TRUSTED',
      ],
      [
        'a name not found',
        () => new Error('getaddrinfo ENOTFOUND acme.example'),
        'ORG_NOT_REACHED',
      ],
    ])('tries again at once, and says %s as it is met', async (_what, thrown, code) => {
      const [orgRegistry, orgManager] = [
        createMockOrgRegistry(makeCreds()),
        createMockOrgManager(makeOrg()),
      ];
      await leftAlone(thrown, orgRegistry, orgManager);

      mockIdentity.mockRejectedValueOnce(thrown());
      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toMatchObject({
        code,
      });
      mockIdentity.mockResolvedValueOnce({ user_id: 'u1' });
      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).resolves.toBeDefined();
    });

    it('has an org that does not answer waited for, as before', async () => {
      const [orgRegistry, orgManager] = [
        createMockOrgRegistry(makeCreds()),
        createMockOrgManager(makeOrg()),
      ];
      await leftAlone(
        () => Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
        orgRegistry,
        orgManager,
      );

      const checks = mockIdentity.mock.calls.length;
      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).rejects.toThrow(
        'ORG_TEMPORARILY_UNREACHABLE: "test-org" failed several times in a row, so SandForge ' +
          'waits a moment before calling it again. Try again in a minute.',
      );
      expect(mockIdentity).toHaveBeenCalledTimes(checks);
    });
  });

  describe('several requests that need an org at once', () => {
    /** An org whose stored session expired, and a CLI that renews it once. */
    function expiredSession() {
      const orgManager = createMockOrgManager(makeOrg());
      const orgRegistry = createMockOrgRegistry(makeCreds());
      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockResolvedValue({ user_id: 'u1' });
      return { orgManager, orgRegistry };
    }
    const answers = (result: Record<string, unknown>) =>
      ({ stdout: JSON.stringify({ result }), stderr: '' }) as never;

    it('renew its session once, each with a connection of its own to the session renewed', async () => {
      const { orgManager, orgRegistry } = expiredSession();
      mockCliInvoker
        .mockResolvedValueOnce(answers({ instanceUrl: 'https://moved.my.salesforce.com' }))
        .mockResolvedValueOnce(answers({ accessToken: 'renewed-token' }));

      const conns = await Promise.all(
        Array.from({ length: 5 }, () => getJsforceConnection('org-1', orgRegistry, orgManager)),
      );

      expect(mockCliInvoker).toHaveBeenCalledTimes(2);
      // The check the expired session failed, and the renewed one's.
      expect(mockIdentity).toHaveBeenCalledTimes(2);
      expect(orgRegistry.saveOrg).toHaveBeenCalledTimes(1);
      expect(new Set(conns).size).toBe(5);
      for (const conn of conns) {
        expect(conn).toMatchObject({
          instanceUrl: 'https://moved.my.salesforce.com',
          accessToken: 'renewed-token',
        });
      }
    });

    it('fail together, counted as one failure, and the next one tries again', async () => {
      const { orgManager, orgRegistry } = expiredSession();
      mockCliInvoker.mockRejectedValue(new Error('sf not found') as never);

      const settled = await Promise.allSettled(
        Array.from({ length: 4 }, () => getJsforceConnection('org-1', orgRegistry, orgManager)),
      );

      expect(settled.map(({ status }) => status)).toEqual(Array(4).fill('rejected'));
      expect(getCircuitBreaker('org-1').getFailureCount()).toBe(1);
      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).resolves.toBeDefined();
    });

    it('do not wait for the check of another session: one signed in to again is checked by itself', async () => {
      const orgManager = createMockOrgManager(makeOrg());
      const orgRegistry = createMockOrgRegistry(makeCreds());
      let answerFirst: (identity: unknown) => void = () => undefined;
      mockIdentity
        .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
        .mockResolvedValue({ user_id: 'u1' });
      const first = getJsforceConnection('org-1', orgRegistry, orgManager);
      await vi.waitFor(() => expect(mockIdentity).toHaveBeenCalledTimes(1));
      vi.mocked(orgRegistry.getCredentials).mockResolvedValue(
        makeCreds({ accessToken: 'signed-in-again' }),
      );

      await expect(getJsforceConnection('org-1', orgRegistry, orgManager)).resolves.toMatchObject({
        accessToken: 'signed-in-again',
      });

      answerFirst({ user_id: 'u1' });
      await expect(first).resolves.toMatchObject({ accessToken: 'token-123' });
    });
  });

  describe('requests of a connection check', () => {
    it('counts what the identity check of a new connection sends, and nothing for a pooled one served without it', async () => {
      const jsforce = (await import('jsforce')).default;
      // A connection whose identity call reads the version root, then the
      // identity URL, each a request, as jsforce's does.
      vi.mocked(jsforce.Connection).mockImplementationOnce(function () {
        const conn = {
          request: vi.fn(async (_url: string) => ({
            identity: 'https://test.salesforce.com/id/x',
          })),
          identity: async () => {
            await conn.request('/services/data/v62.0');
            await conn.request('https://test.salesforce.com/id/x?format=json');
            return { user_id: 'u1', organization_id: '00D1' };
          },
        };
        return conn;
      } as never);
      const before = connectionCheckRequests();
      const orgRegistry = createMockOrgRegistry(makeCreds());
      const orgManager = createMockOrgManager(makeOrg());

      await getJsforceConnection('org-1', orgRegistry, orgManager);
      await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(connectionCheckRequests() - before).toBe(2);
    });
  });

  describe('identity observer', () => {
    /**
     * An identity answer in the shape a sandbox returns it (the keys read on
     * a live sandbox), with made-up values: the org it names is the part a
     * refresh changes.
     */
    function identityAnswer(organizationId: string): Record<string, unknown> {
      return {
        id: `https://test.salesforce.com/id/${organizationId}/005XX00000AbCdEYA0`,
        asserted_user: true,
        user_id: '005XX00000AbCdEYA0',
        organization_id: organizationId,
        username: 'admin@acme.test.uat',
        display_name: 'Admin',
        urls: { rest: 'https://acme--uat.sandbox.my.salesforce.com/services/data/v{version}/' },
        active: true,
        user_type: 'STANDARD',
        language: 'fr',
        locale: 'fr_FR',
        utcOffset: 3600000,
        last_modified_date: '2026-09-01T08:00:00.000+0000',
      };
    }

    afterEach(() => {
      observeValidatedIdentities(undefined);
    });

    it('tells the observer which org a newly validated connection reached', async () => {
      const observer = vi.fn();
      observeValidatedIdentities(observer);
      mockIdentity.mockResolvedValueOnce(identityAnswer('00DXX00000AbCdE2A1'));

      await getJsforceConnection(
        'org-1',
        createMockOrgRegistry(makeCreds()),
        createMockOrgManager(makeOrg()),
      );

      expect(observer).toHaveBeenCalledWith('org-1', { organizationId: '00DXX00000AbCdE2A1' });
    });

    it('tells the observer the org a CLI token refresh reconnected to', async () => {
      // A refreshed sandbox: the stored token belongs to the org that is gone,
      // and the CLI's session for the same username opens the new one.
      const observer = vi.fn();
      observeValidatedIdentities(observer);
      mockIdentity
        .mockRejectedValueOnce(new Error('INVALID_SESSION_ID'))
        .mockResolvedValueOnce(identityAnswer('00Dxx00000FgHiJ3B2'));
      mockCliInvoker
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ result: { instanceUrl: 'https://test.my.salesforce.com' } }),
          stderr: '',
        } as never)
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ result: { accessToken: 'token-of-the-new-org' } }),
          stderr: '',
        } as never);

      await getJsforceConnection(
        'org-1',
        createMockOrgRegistry(makeCreds()),
        createMockOrgManager(makeOrg()),
      );

      expect(observer).toHaveBeenCalledTimes(1);
      expect(observer).toHaveBeenCalledWith('org-1', { organizationId: '00Dxx00000FgHiJ3B2' });
    });

    it('hands over the connection even when the observer throws', async () => {
      observeValidatedIdentities(() => {
        throw new Error('observer down');
      });
      mockIdentity.mockResolvedValueOnce(identityAnswer('00DXX00000AbCdE2A1'));
      const orgRegistry = createMockOrgRegistry(makeCreds());

      const conn = await getJsforceConnection(
        'org-1',
        orgRegistry,
        createMockOrgManager(makeOrg()),
      );

      expect(conn).toBeDefined();
      expect(getCircuitBreaker('org-1').getFailureCount()).toBe(0);
    });

    it('is not asked about a connection served from the pool', async () => {
      const observer = vi.fn();
      observeValidatedIdentities(observer);
      mockIdentity.mockResolvedValueOnce(identityAnswer('00DXX00000AbCdE2A1'));
      const orgRegistry = createMockOrgRegistry(makeCreds());
      const orgManager = createMockOrgManager(makeOrg());

      await getJsforceConnection('org-1', orgRegistry, orgManager);
      await getJsforceConnection('org-1', orgRegistry, orgManager);

      expect(mockIdentity).toHaveBeenCalledTimes(1);
      expect(observer).toHaveBeenCalledTimes(1);
    });

    it('stops telling an observer taken away', async () => {
      const observer = vi.fn();
      observeValidatedIdentities(observer);
      observeValidatedIdentities(undefined);
      mockIdentity.mockResolvedValueOnce(identityAnswer('00DXX00000AbCdE2A1'));

      await getJsforceConnection(
        'org-1',
        createMockOrgRegistry(makeCreds()),
        createMockOrgManager(makeOrg()),
      );

      expect(observer).not.toHaveBeenCalled();
    });
  });

  /**
   * The extension host carries ELECTRON_RUN_AS_NODE=1 and VS Code's own
   * variables; the token reads start sf without them, as every sf run of the
   * extension does and as a terminal of the window gets it.
   */
  describe('the requests its sf reads sent the org', () => {
    afterEach(() => {
      mockCliInvoker.mockReset();
    });

    const shown = {
      stdout: JSON.stringify({ result: { instanceUrl: 'https://test.my.salesforce.com' } }),
    };
    const token = (accessToken: string) => ({
      stdout: JSON.stringify({ result: { accessToken } }),
    });

    /** Answers each `sf` command of the read in turn, a rejection for one that failed. */
    function cli(...answers: Array<{ stdout: string } | Error>): void {
      for (const answer of answers) {
        if (answer instanceof Error) mockCliInvoker.mockRejectedValueOnce(answer as never);
        else mockCliInvoker.mockResolvedValueOnce({ ...answer, stderr: '' } as never);
      }
    }

    it('counts one for each sf command that answered: the display and the token, each asking the org once', async () => {
      cli(shown, token('fresh-token'));

      const read = await refreshTokenViaCli('admin@test.com');

      expect(read.sfRequests).toBe(2);
    });

    it('counts none for a display that failed, which the read goes on without', async () => {
      cli(new Error('Command failed: sf org display'), token('fresh-token'));

      const read = await refreshTokenViaCli('admin@test.com');

      expect(read).toEqual({ accessToken: 'fresh-token', instanceUrl: undefined, sfRequests: 1 });
    });

    it('counts the display it falls back on, and nothing for a CLI that has no show-access-token', async () => {
      cli(
        shown,
        new Error('Warning: org auth show-access-token is not a sf command.'),
        token('legacy-token'),
      );

      const read = await refreshTokenViaCli('admin@test.com');

      expect(read).toEqual({
        accessToken: 'legacy-token',
        instanceUrl: 'https://test.my.salesforce.com',
        sfRequests: 2,
      });
    });

    it('says of a token that it is the one sf had stored, when sf could not renew the session', async () => {
      const warned = JSON.stringify({
        result: { accessToken: 'stored-token' },
        warnings: ['Unable to refresh auth for org. Access token may be stale.'],
      });
      cli(shown, { stdout: warned }, shown, token('fresh-token'));

      expect(await refreshTokenViaCli('admin@test.com')).toMatchObject({
        accessToken: 'stored-token',
        notRenewed: true,
      });
      expect(await refreshTokenViaCli('admin@test.com')).not.toHaveProperty('notRenewed');
    });

    it('keeps what sf said as it gave no token, which its display after it says nothing of', async () => {
      const refused =
        'Error authenticating with the refresh token due to: expired access/refresh token';
      cli(
        shown,
        new Error(refused),
        token("[REDACTED] Use 'sf org auth show-access-token' to view"),
      );

      const failure = await refreshTokenViaCli('admin@test.com').catch((err: unknown) => err);

      expect(failure).toBeInstanceOf(NoSfTokenError);
      expect((failure as NoSfTokenError).said).toBe(refused);
      expect((failure as Error).message).toContain(`returned an access token (${refused}). The`);
    });

    it('counts a show-access-token that answered with no usable token, and the display after it', async () => {
      cli(
        shown,
        token("[REDACTED] Use 'sf org auth show-access-token' to view"),
        token('legacy-token'),
      );

      const read = await refreshTokenViaCli('admin@test.com');

      expect(read.accessToken).toBe('legacy-token');
      expect(read.sfRequests).toBe(3);
    });
  });

  describe('the environment of its sf reads', () => {
    const realPlatform = process.platform;
    const savedElectron = process.env.ELECTRON_RUN_AS_NODE;
    const savedPid = process.env.VSCODE_PID;

    beforeEach(() => {
      process.env.ELECTRON_RUN_AS_NODE = '1';
      process.env.VSCODE_PID = String(ANOTHER_PID);
    });

    afterEach(() => {
      Object.defineProperty(process, 'platform', { value: realPlatform });
      if (savedElectron === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = savedElectron;
      if (savedPid === undefined) delete process.env.VSCODE_PID;
      else process.env.VSCODE_PID = savedPid;
      mockDirectCall.mockReset();
    });

    const answers = [
      { stdout: JSON.stringify({ result: { instanceUrl: 'https://test.my.salesforce.com' } }) },
      { stdout: JSON.stringify({ result: { accessToken: 'fresh-token' } }) },
    ];

    it.each([
      ['linux', () => mockDirectCall, (call: unknown[]) => call[2]],
      ['win32', () => mockShellCall, (call: unknown[]) => call[1]],
    ] as const)(
      'on %s, holds no VS Code variable and turns colours off',
      async (platform, invoker, optionsOf) => {
        Object.defineProperty(process, 'platform', { value: platform });
        for (const answer of answers) {
          invoker().mockResolvedValueOnce({ ...answer, stderr: '' } as never);
        }

        await expect(refreshTokenViaCli('admin@test.com')).resolves.toEqual({
          accessToken: 'fresh-token',
          instanceUrl: 'https://test.my.salesforce.com',
          sfRequests: 2,
        });

        expect(invoker().mock.calls).toHaveLength(2);
        for (const call of invoker().mock.calls) {
          const { env } = optionsOf(call) as { env: NodeJS.ProcessEnv };
          expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
          expect(env.VSCODE_PID).toBeUndefined();
          expect(env.PATH).toBe(process.env.PATH);
          expect(env.NO_COLOR).toBe('1');
        }
      },
    );
  });
});
