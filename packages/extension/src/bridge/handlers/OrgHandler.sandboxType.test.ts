import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { OrgHandler } from './OrgHandler';
import type { HandlerDeps } from './HandlerTypes';
import { inboundRequest } from '../../test/mockFactories.js';

/**
 * A sandbox's kind is read as it is connected, whatever way it was: an import
 * from the CLI, a browser, JWT or device sign-in, a password. Nothing read it:
 * its badge read SANDBOX, and a Full copy was offered demo data to fill it
 * with as an empty Developer Edition org is.
 */

function createDeps(): HandlerDeps {
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: { updateState: vi.fn() } as unknown as HandlerDeps['stateSync'],
    orgManager: {
      getAllOrgs: vi.fn().mockReturnValue([]),
      getOrg: vi.fn(),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {
      saveOrg: vi.fn().mockResolvedValue(undefined),
    } as unknown as HandlerDeps['orgRegistry'],
    configStore: {} as HandlerDeps['configStore'],
    secretVault: {} as HandlerDeps['secretVault'],
    authProvider: {} as HandlerDeps['authProvider'],
    sfdxBridge: {} as HandlerDeps['sfdxBridge'],
    nextId: vi.fn().mockReturnValue('gen-id'),
  };
}

function connectMsg(payload: Record<string, unknown>) {
  return inboundRequest({
    id: 'req-connect',
    type: 'org:connect',
    timestamp: Date.now(),
    payload: { orgId: '', ...payload },
  });
}

/** The types the handler posted, in order. */
function posted(deps: HandlerDeps): string[] {
  return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
    (call) => (call[0] as { type: string }).type,
  );
}

describe('OrgHandler reads the kind of the sandboxes it connects', () => {
  let deps: HandlerDeps;
  let readSandboxTypes: Mock<(orgIds: readonly string[]) => Promise<void>>;

  beforeEach(() => {
    deps = createDeps();
    readSandboxTypes = vi
      .fn<(orgIds: readonly string[]) => Promise<void>>()
      .mockResolvedValue(undefined);
  });

  it('reads the kinds of every org an import saved, under the ids they were saved under', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockResolvedValue([
        { org: { id: 'org-uat', username: 'a@example.com.uat' }, credentials: {} },
        { org: { id: 'org-qa', username: 'a@example.com.qa' }, credentials: {} },
      ]),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps, { readSandboxTypes }).handle(
      connectMsg({ authMethod: 'sfdx_import' }),
    );

    expect(readSandboxTypes).toHaveBeenCalledWith(['org-uat', 'org-qa']);
    expect(posted(deps)).toContain('org:statusChanged');
  });

  it('reads the kind of the org a browser sign-in saved', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      loginWeb: vi.fn().mockResolvedValue({
        username: 'admin@example.com.uat',
        orgId: 'org-9',
        instanceUrl: 'https://example--uat.sandbox.my.salesforce.com',
      }),
      findOrg: vi.fn().mockResolvedValue({
        org: { id: 'org-9', orgId: 'org-9', alias: 'uat', username: 'admin@example.com.uat' },
        credentials: {},
      }),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps, { readSandboxTypes }).handle(
      connectMsg({ authMethod: 'oauth_web' }),
    );

    expect(readSandboxTypes).toHaveBeenCalledWith(['org-9']);
  });

  it('reads the kind of an org signed in to with a password', async () => {
    deps.authProvider = {
      authenticate: vi.fn().mockResolvedValue({
        success: true,
        accessToken: 'not-a-token',
        instanceUrl: 'https://example--uat.sandbox.my.salesforce.com',
      }),
      validateConnection: vi.fn().mockResolvedValue({
        userId: '005000000000001AAA',
        username: 'u@example.com.uat',
        displayName: 'U',
        orgId: '00Dxx0000000002AAA',
        orgName: 'Example',
        orgType: 'Enterprise Edition',
        isSandbox: true,
      }),
      buildConnectionConfig: vi.fn().mockReturnValue({ loginUrl: 'https://test.salesforce.com' }),
    } as unknown as HandlerDeps['authProvider'];

    await new OrgHandler(deps, { readSandboxTypes }).handle(
      connectMsg({
        authMethod: 'usernamePassword',
        username: 'u@example.com.uat',
        password: 'secret',
        loginUrl: 'https://test.salesforce.com',
      }),
    );

    expect(readSandboxTypes).toHaveBeenCalledWith(['00Dxx0000000002AAA']);
  });

  it('answers the request as before when the kinds cannot be read', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockResolvedValue([{ org: { id: 'org-7' }, credentials: {} }]),
    } as unknown as HandlerDeps['sfdxBridge'];
    readSandboxTypes.mockRejectedValue(new Error('unreachable'));

    await new OrgHandler(deps, { readSandboxTypes }).handle(
      connectMsg({ authMethod: 'sfdx_import' }),
    );
    await Promise.resolve();

    expect(posted(deps)).toContain('org:statusChanged');
    expect(posted(deps)).not.toContain('org:error');
  });

  it('reads nothing when the connection fails', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockRejectedValue(new Error('sf exploded')),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps, { readSandboxTypes }).handle(
      connectMsg({ authMethod: 'sfdx_import' }),
    );

    expect(readSandboxTypes).not.toHaveBeenCalled();
  });
});
