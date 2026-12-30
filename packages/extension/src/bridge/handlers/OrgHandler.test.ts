import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CLI_LOGIN_ENDED_MESSAGE, OrgHandler } from './OrgHandler';
import type { HandlerDeps } from './HandlerTypes';
import type { BaseMessage, SalesforceOrg, UUID } from '@sandforge/shared';
import {
  DEVELOPMENT_ORG_COLOR,
  OrgSafetyTier,
  PRODUCTION_ORG_COLOR,
  guardTierOf,
} from '@sandforge/shared';
import { getConnectionPool } from '../../core/connection/ConnectionHelper';
import { OrgManager } from '../../core/connection/OrgManager';
import { OrgRegistry } from '../../core/connection/OrgRegistry';
import { ConfigStore } from '../../core/storage/ConfigStore';
import { SandboxRefreshDetector } from '../../modules/monitor/SandboxRefreshDetector';
import type { SfdxUnreadableOrg } from '../../core/connection/SfdxBridge';
import { PanelWordedError } from '../../core/connection/orgFailure';
import type { InboundRequest } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import type { ExternalBrowserAdapter } from '../../adapters/browser/ExternalBrowserAdapter';

function createMockDeps(): HandlerDeps {
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: { updateState: vi.fn() } as unknown as HandlerDeps['stateSync'],
    orgManager: {
      getAllOrgs: vi.fn().mockReturnValue([{ id: 'org-1', alias: 'dev', status: 'connected' }]),
      getOrg: vi.fn(),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {
      saveOrg: vi.fn().mockResolvedValue(undefined),
      removeOrg: vi.fn().mockResolvedValue(undefined),
    } as unknown as HandlerDeps['orgRegistry'],
    configStore: {} as HandlerDeps['configStore'],
    secretVault: {} as HandlerDeps['secretVault'],
    authProvider: {} as HandlerDeps['authProvider'],
    sfdxBridge: {} as HandlerDeps['sfdxBridge'],
    nextId: vi.fn().mockReturnValue('test-id'),
  };
}

function createMsg(
  type: string,
  payload: Record<string, unknown> = {},
): InboundRequest & { payload: Record<string, unknown> } {
  return inboundRequest({ id: 'req-99', type, timestamp: Date.now(), payload });
}

describe('OrgHandler', () => {
  let handler: OrgHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    deps = createMockDeps();
    handler = new OrgHandler(deps);
  });

  it('returns false for unknown message types', async () => {
    expect(await handler.handle(createMsg('unknown:type'))).toBe(false);
  });

  it('handles org:list with correlationId', async () => {
    const result = await handler.handle(createMsg('org:list'));
    expect(result).toBe(true);

    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('org:list:response');
    expect(response.correlationId).toBe('req-99');
    expect(response.payload.orgs).toHaveLength(1);
  });

  it('says with every org list which org is chosen, which a page opens on', async () => {
    // Without it, a page opened later took the first connected org of the
    // list, and wrote to it, while the status bar named the org chosen.
    const listed = async (type: string, payload?: Record<string, unknown>) => {
      const post = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
      post.mockClear();
      await handler.handle(createMsg(type, payload));
      return post.mock.calls
        .map(([message]) => message as { type: string; payload: Record<string, unknown> })
        .find((message) => message.type === 'org:list:response')?.payload.selectedOrgId;
    };
    const org = { id: 'org-1', alias: 'dev', appearance: {}, tags: [] };
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue(org);
    deps.orgRegistry.updateOrgMetadata = vi.fn();
    const edit = { orgId: 'org-1', alias: 'dev', color: '#4a9eff', tags: [] };

    deps.stateSync = {
      updateState: vi.fn(),
      getState: () => ({ selectedOrgId: 'org-2' }),
    } as unknown as HandlerDeps['stateSync'];
    expect(await listed('org:list')).toBe('org-2');
    expect(await listed('org:update', edit)).toBe('org-2');

    // Said too when none was: the page then takes the first of the list.
    deps.stateSync = {
      updateState: vi.fn(),
      getState: () => ({ selectedOrgId: null }),
    } as unknown as HandlerDeps['stateSync'];
    expect(await listed('org:list')).toBeNull();
  });

  it('handles org:disconnect with correlationId', async () => {
    const result = await handler.handle(createMsg('org:disconnect', { orgId: 'org-1' }));
    expect(result).toBe(true);

    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('org:statusChanged');
    expect(response.correlationId).toBe('req-99');
    expect(response.payload.status).toBe('disconnected');
  });

  it('answers why an org was not disconnected, and gives the list as it still is', async () => {
    vi.mocked(deps.orgRegistry.removeOrg).mockRejectedValue(new Error('The keyring is locked.'));

    expect(await handler.handle(createMsg('org:disconnect', { orgId: 'org-1' }))).toBe(true);

    const posted = vi.mocked(deps.broker.postToWebview).mock.calls.map(([message]) => message);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      type: 'org:error',
      correlationId: 'req-99',
      payload: { message: 'The keyring is locked.', code: 'ORG_DISCONNECT_FAILED' },
    });
    expect(deps.stateSync.updateState).toHaveBeenCalledWith({
      orgs: [expect.objectContaining({ id: 'org-1' })],
    });
  });

  it('handles org:select: invokes the selection callback and broadcasts org:selected', async () => {
    deps.onOrgSelected = vi.fn();
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
      id: 'org-1',
      alias: 'dev',
    });

    const result = await handler.handle(createMsg('org:select', { orgId: 'org-1' }));
    expect(result).toBe(true);

    expect(deps.onOrgSelected).toHaveBeenCalledWith('org-1');
    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('org:selected');
    expect(response.payload.orgId).toBe('org-1');
  });

  it('org:select without the callback still broadcasts (no crash on partial deps)', async () => {
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue({
      id: 'org-1',
    });

    const result = await handler.handle(createMsg('org:select', { orgId: 'org-1' }));
    expect(result).toBe(true);
    const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(response.type).toBe('org:selected');
  });

  it('org:select on an unknown org warns and does not broadcast', async () => {
    deps.onOrgSelected = vi.fn();
    (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockReturnValue(undefined);

    const result = await handler.handle(createMsg('org:select', { orgId: 'ghost' }));
    expect(result).toBe(true);

    expect(deps.onOrgSelected).not.toHaveBeenCalled();
    const calls = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.every((c) => (c[0] as { type: string }).type !== 'org:selected')).toBe(true);
  });

  describe('org:disconnect evicts the pooled access token', () => {
    const ORG_ID = 'org-1' as UUID;

    afterEach(() => {
      getConnectionPool().remove(ORG_ID);
    });

    it('removes the org entry from the connection pool', async () => {
      const pool = getConnectionPool();
      pool.acquire(ORG_ID, 'https://dev.my.salesforce.com', 'token-to-revoke');
      expect(pool.get(ORG_ID)?.accessToken).toBe('token-to-revoke');

      await handler.handle(createMsg('org:disconnect', { orgId: ORG_ID }));

      expect(pool.get(ORG_ID)).toBeUndefined();
    });

    it('leaves other orgs pooled', async () => {
      const pool = getConnectionPool();
      const other = 'org-2' as UUID;
      pool.acquire(ORG_ID, 'https://dev.my.salesforce.com', 'token-to-revoke');
      pool.acquire(other, 'https://qa.my.salesforce.com', 'token-kept');

      await handler.handle(createMsg('org:disconnect', { orgId: ORG_ID }));

      expect(pool.get(ORG_ID)).toBeUndefined();
      expect(pool.get(other)?.accessToken).toBe('token-kept');
      pool.remove(other);
    });

    it('does not touch the pool when the payload is rejected', async () => {
      const pool = getConnectionPool();
      pool.acquire(ORG_ID, 'https://dev.my.salesforce.com', 'token-to-revoke');

      await handler.handle(createMsg('org:disconnect', {}));

      expect(pool.get(ORG_ID)?.accessToken).toBe('token-to-revoke');
    });
  });

  describe('org:connect login URL', () => {
    /** The org:error reply posted for the connect request, if any. */
    function connectError(): { code?: string } | undefined {
      const calls = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls;
      const reply = calls
        .map((c) => c[0] as { type: string; payload: { code?: string } })
        .find((m) => m.type === 'org:error');
      return reply?.payload;
    }

    it.each([
      ['a host that is not Salesforce', 'https://evil.example.com'],
      ['a Salesforce name used as a prefix', 'https://login.salesforce.com.evil.io'],
      ['a path after the host', 'https://login.salesforce.com/"&calc&"'],
    ])(
      'refuses %s for username/password before any credential is sent',
      async (_label, loginUrl) => {
        const authenticate = vi.fn();
        deps.authProvider = { authenticate } as unknown as HandlerDeps['authProvider'];

        await handler.handle(
          createMsg('org:connect', {
            orgId: '',
            authMethod: 'usernamePassword',
            username: 'u@example.com',
            password: 'secret',
            loginUrl,
          }),
        );

        expect(authenticate).not.toHaveBeenCalled();
        expect(connectError()?.code).toBe('INVALID_LOGIN_URL');
      },
    );

    it.each([
      ['a host that is not Salesforce', 'https://evil.example.com'],
      ['a Salesforce name used as a prefix', 'https://login.salesforce.com.evil.io'],
      ['an environment variable in the path', 'https://login.salesforce.com/%PATH%'],
    ])('refuses %s for OAuth web before the CLI runs', async (_label, loginUrl) => {
      const loginWeb = vi.fn();
      const isCliAvailable = vi.fn().mockResolvedValue(true);
      deps.sfdxBridge = { loginWeb, isCliAvailable } as unknown as HandlerDeps['sfdxBridge'];

      await handler.handle(
        createMsg('org:connect', { orgId: '', authMethod: 'oauth_web', loginUrl }),
      );

      expect(loginWeb).not.toHaveBeenCalled();
      expect(connectError()?.code).toBe('INVALID_LOGIN_URL');
    });

    it('points a login host on another Salesforce cloud to Import from Salesforce CLI, as the button reads', async () => {
      const authenticate = vi.fn();
      deps.authProvider = { authenticate } as unknown as HandlerDeps['authProvider'];

      await handler.handle(
        createMsg('org:connect', {
          orgId: '',
          authMethod: 'usernamePassword',
          username: 'u@example.com',
          password: 'secret',
          loginUrl: 'https://x.my.salesforce.mil',
        }),
      );

      expect(authenticate).not.toHaveBeenCalled();
      const reply = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map((c) => c[0] as { type: string; payload: { code?: string; message?: string } })
        .find((m) => m.type === 'org:error');
      expect(reply?.payload.code).toBe('INVALID_LOGIN_URL');
      expect(reply?.payload.message).toMatch(/then add it with Import from Salesforce CLI\./);
      expect(reply?.payload.message).toMatch(/sf org login web --instance-url/);
    });

    it.each([
      ['a Developer Edition org', false, 'Developer Edition', 'Developer', OrgSafetyTier.LOW],
      ['a production org', false, 'Enterprise Edition', 'Production', OrgSafetyTier.CRITICAL],
      ['a sandbox', true, 'Enterprise Edition', 'Sandbox', OrgSafetyTier.MEDIUM],
    ])(
      'registers %s signed in with a password as the kind its Organization record says',
      async (_label, isSandbox, edition, orgType, safetyTier) => {
        deps.authProvider = {
          authenticate: vi.fn().mockResolvedValue({
            success: true,
            accessToken: 'not-a-token',
            instanceUrl: 'https://acme.my.salesforce.com',
          }),
          validateConnection: vi.fn().mockResolvedValue({
            userId: '005000000000001AAA',
            username: 'u@example.com',
            displayName: 'U',
            orgId: '00D000000000001AAA',
            orgName: 'Acme',
            orgType: edition,
            isSandbox,
          }),
          buildConnectionConfig: vi
            .fn()
            .mockReturnValue({ loginUrl: 'https://login.salesforce.com' }),
        } as unknown as HandlerDeps['authProvider'];

        await handler.handle(
          createMsg('org:connect', {
            orgId: '',
            authMethod: 'usernamePassword',
            username: 'u@example.com',
            password: 'secret',
            loginUrl: 'https://login.salesforce.com',
          }),
        );

        const saved = (deps.orgRegistry.saveOrg as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as
          | SalesforceOrg
          | undefined;
        expect(saved).toMatchObject({ orgType, safetyTier, metadata: { edition } });
        // A list of features was written on every connection, empty, and read
        // by nothing.
        expect(saved?.metadata).not.toHaveProperty('features');
        // No alias typed: the org is named by its own name, never by the
        // username its alias then holds.
        expect(saved).toMatchObject({ alias: 'u@example.com', organizationName: 'Acme' });
      },
    );

    it('names View Setup and Configuration when the user signed in may not read the Organization record', async () => {
      deps.authProvider = {
        authenticate: vi.fn().mockResolvedValue({
          success: true,
          accessToken: 'not-a-token',
          instanceUrl: 'https://acme.my.salesforce.com',
        }),
        validateConnection: vi.fn().mockRejectedValue(
          Object.assign(new Error("sObject type 'Organization' is not supported."), {
            name: 'INVALID_TYPE',
            errorCode: 'INVALID_TYPE',
          }),
        ),
      } as unknown as HandlerDeps['authProvider'];

      await handler.handle(
        createMsg('org:connect', {
          orgId: '',
          alias: 'uat',
          authMethod: 'usernamePassword',
          username: 'u@example.com',
          password: 'secret',
          loginUrl: 'https://login.salesforce.com',
        }),
      );

      const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        ([message]) => message as { type: string; payload: { code?: string; message?: string } },
      );
      const refused = posted.find((message) => message.type === 'org:error');
      expect(refused?.payload.code).toBe('ORG_UNTYPED');
      expect(refused?.payload.message).toBe(
        "uat would not show its Organization record (sObject type 'Organization' is not " +
          'supported.): reading it takes the View Setup and Configuration permission, which the ' +
          'user SandForge connects as lacks: give it to them, or connect as a user who has it. ' +
          'The org was not added.',
      );
      // For the page, and its notification, which say it in their language.
      const failure = {
        code: 'recordRefused',
        params: { org: 'uat' },
        reason: { text: "INVALID_TYPE: sObject type 'Organization' is not supported." },
      };
      expect(refused?.payload).toMatchObject({ failure });
      expect(posted.find((message) => message.type === 'notification')?.payload).toMatchObject({
        code: 'ORG_UNREADABLE',
        failure,
      });
      expect(deps.orgRegistry.saveOrg).not.toHaveBeenCalled();
    });

    it('sends username/password credentials to the origin of the login URL', async () => {
      const authenticate = vi.fn().mockResolvedValue({ success: false, error: 'bad password' });
      deps.authProvider = { authenticate } as unknown as HandlerDeps['authProvider'];

      await handler.handle(
        createMsg('org:connect', {
          orgId: '',
          authMethod: 'usernamePassword',
          username: 'u@example.com',
          password: 'secret',
          loginUrl: 'https://Acme.my.salesforce.com/',
        }),
      );

      expect(authenticate).toHaveBeenCalledWith(
        expect.objectContaining({ loginUrl: 'https://acme.my.salesforce.com' }),
      );
    });

    it('hands OAuth web the origin of the login URL, not the raw string', async () => {
      const loginWeb = vi.fn().mockResolvedValue(undefined);
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        loginWeb,
        listOrgs: vi.fn().mockResolvedValue([]),
      } as unknown as HandlerDeps['sfdxBridge'];

      await handler.handle(
        createMsg('org:connect', {
          orgId: '',
          authMethod: 'oauth_web',
          alias: 'uat',
          loginUrl: 'https://TEST.salesforce.com/',
        }),
      );

      expect(loginWeb).toHaveBeenCalledWith(
        'uat',
        'https://test.salesforce.com',
        expect.any(AbortSignal),
      );
    });
  });

  describe('org:connect with a method that is not implemented', () => {
    it.each(['saml', 'oauth_password_grant'])(
      'answers %s with UNSUPPORTED_AUTH and touches nothing',
      async (authMethod) => {
        await handler.handle(createMsg('org:connect', { orgId: '', authMethod }));

        const calls = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls;
        const reply = calls
          .map((c) => c[0] as { type: string; correlationId?: string; payload: { code?: string } })
          .find((m) => m.type === 'org:error');
        expect(reply?.payload.code).toBe('UNSUPPORTED_AUTH');
        expect(reply?.correlationId).toBe('req-99');
        expect(deps.orgRegistry.saveOrg).not.toHaveBeenCalled();
      },
    );
  });

  describe('org:update', () => {
    const SAVED: SalesforceOrg = {
      id: 'org-1',
      alias: 'dev',
      username: 'dev@example.com',
      instanceUrl: 'https://dev.my.salesforce.com',
      orgId: 'org-1',
      orgType: 'Sandbox',
      authMethod: 'oauth_web',
      safetyTier: OrgSafetyTier.MEDIUM,
      appearance: { color: '#4a9eff', icon: 'cloud', position: 2 },
      metadata: { apiVersion: '62.0', edition: 'Developer' },
      status: 'connected',
      lastConnected: '2026-09-01T00:00:00Z',
      tags: [],
    };

    /** A real registry over an in-memory store, so a reload can be replayed. */
    function registryHarness(): {
      store: Map<string, unknown>;
      orgManager: OrgManager;
      orgRegistry: OrgRegistry;
    } {
      const store = new Map<string, unknown>();
      const configStore = {
        get: (key: string) => store.get(key),
        set: (key: string, value: unknown) => {
          store.set(key, value);
        },
        delete: (key: string) => store.delete(key),
        getByCategory: () => Object.fromEntries(store),
      } as unknown as HandlerDeps['configStore'];
      const secretVault = {
        storeObject: vi.fn().mockResolvedValue(undefined),
      } as unknown as HandlerDeps['secretVault'];
      const orgManager = new OrgManager();
      const orgRegistry = new OrgRegistry(configStore, secretVault, orgManager);
      configStore.set('org.org-1', SAVED, 'orgs');
      orgRegistry.loadAll();
      deps.orgManager = orgManager;
      deps.orgRegistry = orgRegistry;
      deps.configStore = configStore;
      return { store, orgManager, orgRegistry };
    }

    const posted = (): Array<BaseMessage & { payload: Record<string, unknown> }> =>
      (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        ([m]) => m as BaseMessage & { payload: Record<string, unknown> },
      );

    it('saves alias, colour and tags to the registry and answers with the saved list', async () => {
      const { store } = registryHarness();

      const result = await handler.handle(
        createMsg('org:update', {
          orgId: 'org-1',
          alias: 'QA sandbox',
          color: '#F59E0B',
          tags: ['qa', 'eu'],
        }),
      );
      expect(result).toBe(true);

      const saved = store.get('org.org-1') as SalesforceOrg;
      expect(saved.alias).toBe('QA sandbox');
      expect(saved.appearance).toEqual({ color: '#F59E0B', icon: 'cloud', position: 2 });
      expect(saved.tags).toEqual(['qa', 'eu']);
      expect(saved.safetyTier).toBe(OrgSafetyTier.MEDIUM);
      expect(saved.username).toBe('dev@example.com');

      const [reply] = posted();
      expect(reply.type).toBe('org:list:response');
      expect(reply.correlationId).toBe('req-99');
      expect((reply.payload.orgs as SalesforceOrg[])[0].alias).toBe('QA sandbox');
      expect(deps.stateSync.updateState).toHaveBeenCalledWith({
        orgs: [expect.objectContaining({ alias: 'QA sandbox' })],
      });
    });

    it('keeps the edit in the next org:list and after the registry loads again', async () => {
      const { store } = registryHarness();
      await handler.handle(
        createMsg('org:update', {
          orgId: 'org-1',
          alias: 'QA sandbox',
          color: '#F59E0B',
          tags: [],
        }),
      );

      await handler.handle(createMsg('org:list'));
      const list = posted().at(-1);
      expect(list?.type).toBe('org:list:response');
      expect((list?.payload.orgs as SalesforceOrg[])[0].alias).toBe('QA sandbox');

      const reloaded = new OrgManager();
      new OrgRegistry(deps.configStore, {} as HandlerDeps['secretVault'], reloaded).loadAll();
      expect(reloaded.getOrg('org-1' as UUID)?.alias).toBe('QA sandbox');
      expect(store.size).toBe(1);
    });

    it('keeps the edit when the org is imported again from the CLI', async () => {
      registryHarness();
      await handler.handle(
        createMsg('org:update', {
          orgId: 'org-1',
          alias: 'QA sandbox',
          color: '#F59E0B',
          tags: ['qa'],
        }),
      );
      // The CLI knows nothing of the edit: its org carries the defaults.
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        listOrgs: vi.fn().mockResolvedValue([
          {
            org: {
              ...SAVED,
              alias: 'dev@example.com',
              instanceUrl: 'https://dev2.my.salesforce.com',
              appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
              tags: [],
            },
            credentials: { loginUrl: 'https://dev2.my.salesforce.com', accessToken: 'tok' },
          },
        ]),
      } as unknown as HandlerDeps['sfdxBridge'];

      await handler.handle(createMsg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));

      const list = posted()
        .filter((m) => m.type === 'org:list:response')
        .at(-1);
      const [org] = list?.payload.orgs as SalesforceOrg[];
      expect(org.alias).toBe('QA sandbox');
      expect(org.appearance.color).toBe('#F59E0B');
      expect(org.tags).toEqual(['qa']);
      expect(org.instanceUrl).toBe('https://dev2.my.salesforce.com');
    });

    it('marks a sandbox Staging, which Production Guard reads, and keeps the mark when a payload leaves it out', async () => {
      const { store } = registryHarness();
      const edit = { orgId: 'org-1', alias: 'UAT', color: '#4a9eff', tags: [] };

      await handler.handle(createMsg('org:update', { ...edit, staging: true }));
      const marked = store.get('org.org-1') as SalesforceOrg;
      expect(marked.staging).toBe(true);
      expect(guardTierOf(marked)).toBe('staging');
      expect(marked.safetyTier).toBe(OrgSafetyTier.MEDIUM);

      await handler.handle(createMsg('org:update', edit));
      expect((store.get('org.org-1') as SalesforceOrg).staging).toBe(true);

      await handler.handle(createMsg('org:update', { ...edit, staging: false }));
      expect(guardTierOf(store.get('org.org-1') as SalesforceOrg)).toBe('development');
    });

    it('does not change the safety tier even when the payload names one', async () => {
      const { store } = registryHarness();
      await handler.handle(
        createMsg('org:update', {
          orgId: 'org-1',
          alias: 'dev',
          color: '#4a9eff',
          tags: [],
          safetyTier: 'low',
        }),
      );
      expect((store.get('org.org-1') as SalesforceOrg).safetyTier).toBe(OrgSafetyTier.MEDIUM);
    });

    it('answers an unknown org on org:error and writes nothing', async () => {
      const { store } = registryHarness();
      await handler.handle(
        createMsg('org:update', { orgId: 'ghost', alias: 'x', color: '#4a9eff', tags: [] }),
      );

      const [reply] = posted();
      expect(reply.type).toBe('org:error');
      expect(reply.correlationId).toBe('req-99');
      expect(reply.payload.code).toBe('ORG_NOT_FOUND');
      expect(store.has('org.ghost')).toBe(false);
    });

    it.each([
      ['an empty alias', { orgId: 'org-1', alias: '  ', color: '#4a9eff', tags: [] }],
      ['a colour that is not a hex code', { orgId: 'org-1', alias: 'dev', color: 'red', tags: [] }],
      ['tags that are not strings', { orgId: 'org-1', alias: 'dev', color: '#4a9eff', tags: [1] }],
    ])('refuses %s (INVALID_PAYLOAD) and writes nothing', async (_label, payload) => {
      const { store } = registryHarness();
      await handler.handle(createMsg('org:update', payload));

      const [reply] = posted();
      expect(reply.type).toBe('org:error');
      expect(reply.payload.code).toBe('INVALID_PAYLOAD');
      expect((store.get('org.org-1') as SalesforceOrg).alias).toBe('dev');
    });
  });

  describe('importing a sandbox again after a refresh', () => {
    // A refresh gives the sandbox a new org id under the same username. The
    // entry below was registered before it, under the org id it had then.
    const FORMER_ORG_ID = '00DXX00000AbCdE2A1';
    const REFRESHED_ORG_ID = '00Dxx00000FgHiJ3B2';
    const USERNAME = 'admin@acme.test.uat';
    const INSTANCE_URL = 'https://acme--uat.sandbox.my.salesforce.com';

    const REGISTERED: SalesforceOrg = {
      id: FORMER_ORG_ID,
      alias: 'UAT',
      username: USERNAME,
      instanceUrl: INSTANCE_URL,
      orgId: FORMER_ORG_ID,
      orgType: 'Sandbox',
      authMethod: 'sfdx_import',
      safetyTier: OrgSafetyTier.MEDIUM,
      appearance: { color: '#F59E0B', icon: 'cloud', position: 3 },
      metadata: { apiVersion: '62.0', edition: 'Enterprise Edition' },
      status: 'connected',
      lastConnected: '2026-09-01T08:00:00.000Z',
      tags: ['uat'],
    };

    /** The sandbox as the CLI lists it after the refresh: its new org id, and the defaults. */
    function listed(orgId = REFRESHED_ORG_ID, username = USERNAME) {
      return {
        org: {
          ...REGISTERED,
          id: orgId,
          orgId,
          alias: username,
          username,
          appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
          lastConnected: '2026-09-22T09:00:00.000Z',
          tags: [],
        },
        credentials: {
          loginUrl: INSTANCE_URL,
          accessToken: 'token-of-the-new-org',
          instanceUrl: INSTANCE_URL,
          username,
        },
      };
    }

    /** A real registry and refresh detector over one store, as the extension wires them. */
    function harness(): {
      configStore: ConfigStore;
      orgManager: OrgManager;
      detector: SandboxRefreshDetector;
      storeObject: ReturnType<typeof vi.fn>;
    } {
      const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
      configStore.initialize();
      const storeObject = vi.fn().mockResolvedValue(undefined);
      const secretVault = { storeObject } as unknown as HandlerDeps['secretVault'];
      const orgManager = new OrgManager();
      const orgRegistry = new OrgRegistry(configStore, secretVault, orgManager);
      configStore.set(`org.${FORMER_ORG_ID}`, REGISTERED, 'orgs');
      orgRegistry.loadAll();
      const detector = new SandboxRefreshDetector({ configStore, orgManager });
      Object.assign(deps, {
        configStore,
        secretVault,
        orgManager,
        orgRegistry,
        sandboxRefreshes: detector,
      });
      return { configStore, orgManager, detector, storeObject };
    }

    /**
     * Import from a CLI that lists `orgs`, through the path `authMethod` names;
     * a browser sign-in signs in to the first of them, which the CLI shows.
     */
    async function importing(
      authMethod: 'sfdx_import' | 'oauth_web',
      ...orgs: Array<ReturnType<typeof listed>>
    ): Promise<void> {
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        loginWeb: vi.fn().mockResolvedValue({
          username: orgs[0]?.org.username,
          orgId: orgs[0]?.org.orgId,
          instanceUrl: INSTANCE_URL,
        }),
        listOrgs: vi.fn().mockResolvedValue(orgs),
        findOrg: vi.fn().mockResolvedValue(orgs[0]),
      } as unknown as HandlerDeps['sfdxBridge'];
      await handler.handle(createMsg('org:connect', { orgId: '', authMethod }));
    }

    /** The org id the connect request was acknowledged with. */
    function acknowledged(): unknown {
      return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .find((m) => m.type === 'org:statusChanged')?.payload.orgId;
    }

    it.each(['sfdx_import', 'oauth_web'] as const)(
      'updates, through %s, the entry the detector saw refreshed into the org imported',
      async (authMethod) => {
        const { configStore, orgManager, detector, storeObject } = harness();
        // The entry reached the new org through the CLI, and said so.
        detector.observe(FORMER_ORG_ID, { organizationId: REFRESHED_ORG_ID }, 'connection');

        await importing(authMethod, listed());

        const orgs = orgManager.getAllOrgs();
        expect(orgs).toHaveLength(1);
        expect(orgs[0]).toMatchObject({
          id: FORMER_ORG_ID,
          orgId: REFRESHED_ORG_ID,
          alias: 'UAT',
          appearance: expect.objectContaining({ color: '#F59E0B' }),
          tags: ['uat'],
        });
        expect(configStore.get(`org.${REFRESHED_ORG_ID}`)).toBeUndefined();
        expect(storeObject).toHaveBeenCalledWith(
          `org-cred.${FORMER_ORG_ID}`,
          expect.objectContaining({ accessToken: 'token-of-the-new-org' }),
        );
        // What is kept under the entry's id stays with it.
        expect(detector.refreshesOf(FORMER_ORG_ID)).toHaveLength(1);
        expect(acknowledged()).toBe(FORMER_ORG_ID);

        const reloaded = new OrgManager();
        new OrgRegistry(configStore, {} as HandlerDeps['secretVault'], reloaded).loadAll();
        expect(reloaded.getAllOrgs().map((o) => o.id)).toEqual([FORMER_ORG_ID]);
      },
    );

    it('updates, through a JWT sign-in, the entry the detector saw refreshed into the org signed into', async () => {
      const { orgManager, detector } = harness();
      detector.observe(FORMER_ORG_ID, { organizationId: REFRESHED_ORG_ID }, 'connection');
      const imported = listed();
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        loginJwt: vi.fn().mockResolvedValue({ username: USERNAME }),
        findOrg: vi.fn().mockResolvedValue(imported),
      } as unknown as HandlerDeps['sfdxBridge'];

      await handler.handle(
        createMsg('org:connect', {
          orgId: '',
          authMethod: 'jwt',
          alias: 'uat',
          loginUrl: 'https://test.salesforce.com',
          username: USERNAME,
          clientId: '3MVG9FakeConsumerKey.ForTests_Only',
          jwtKeyFile: '/tmp/keys/server.key',
        }),
      );

      expect(orgManager.getAllOrgs().map((o) => o.id)).toEqual([FORMER_ORG_ID]);
      expect(orgManager.getOrg(FORMER_ORG_ID)).toMatchObject({
        orgId: REFRESHED_ORG_ID,
        alias: 'UAT',
      });
      expect(acknowledged()).toBe(FORMER_ORG_ID);
    });

    it('adds the import as it comes when no refresh into its org is on record', async () => {
      const { orgManager } = harness();

      await importing('sfdx_import', listed());

      expect(
        orgManager
          .getAllOrgs()
          .map((o) => o.id)
          .sort(),
      ).toEqual([FORMER_ORG_ID, REFRESHED_ORG_ID].sort());
      expect(orgManager.getOrg(FORMER_ORG_ID)?.orgId).toBe(FORMER_ORG_ID);
      expect(acknowledged()).toBe(REFRESHED_ORG_ID);
    });

    it('does not take the entry for the import when it was refreshed into another org', async () => {
      const { orgManager, detector } = harness();
      detector.observe(FORMER_ORG_ID, { organizationId: '00Dxx00000ZzZzZ7F6' }, 'connection');

      await importing('sfdx_import', listed());

      expect(orgManager.getAllOrgs()).toHaveLength(2);
      expect(orgManager.getOrg(FORMER_ORG_ID)?.alias).toBe('UAT');
    });

    it('does not take the entry for an org imported under another username', async () => {
      const { orgManager, detector } = harness();
      detector.observe(FORMER_ORG_ID, { organizationId: REFRESHED_ORG_ID }, 'connection');

      await importing('sfdx_import', listed(REFRESHED_ORG_ID, 'someone.else@acme.test.uat'));

      expect(orgManager.getAllOrgs()).toHaveLength(2);
      expect(orgManager.getOrg(FORMER_ORG_ID)?.username).toBe(USERNAME);
    });
  });

  describe('what the CLI lists after a sign-in or for an import', () => {
    /** An org as the bridge hands it over: mapped, with a usable token. */
    function imported(alias: string, orgId: string) {
      const username = `admin@${alias}.example`;
      const instanceUrl = `https://acme--${alias}.sandbox.my.salesforce.com`;
      return {
        org: {
          id: orgId,
          alias,
          username,
          instanceUrl,
          orgId,
          orgType: 'Sandbox',
          authMethod: 'sfdx_import',
          safetyTier: OrgSafetyTier.MEDIUM,
          appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
          metadata: { apiVersion: '62.0', edition: 'Enterprise Edition' },
          status: 'connected',
          lastConnected: '2026-09-23T09:00:00.000Z',
          tags: [],
        } satisfies SalesforceOrg,
        credentials: {
          loginUrl: instanceUrl,
          accessToken: `${orgId}!session`,
          instanceUrl,
          username,
        },
      };
    }

    // Listed first: the CLI sorts its orgs by alias.
    const ALPHA = imported('alpha', '00D000000000001AAA');
    const UAT = imported('uat', '00D000000000002AAA');
    const UAT_UNREADABLE: SfdxUnreadableOrg = {
      username: 'admin@uat.example',
      alias: 'uat',
      orgId: '00D000000000002AAA',
      reason: 'sf did not answer within 30 s — check the Salesforce CLI',
      said: {
        text: 'sf did not answer within 30 s — check the Salesforce CLI',
        code: 'cliTimedOut',
        params: { seconds: 30 },
      },
    };
    /** What the panel words the uat org by: its login may stand, so it is imported again. */
    const UAT_LEFT_OUT = { org: 'uat', reason: UAT_UNREADABLE.said, next: 'importAgain' };

    /** A CLI listing `orgs`, and reporting `unreadable` as orgs it gave no token for. */
    function cliListing(
      orgs: Array<ReturnType<typeof imported>>,
      unreadable: SfdxUnreadableOrg[] = [],
    ): void {
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        loginWeb: vi.fn().mockResolvedValue({
          username: 'admin@uat.example',
          orgId: '00D000000000002AAA',
          instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
        }),
        listOrgs: vi.fn(async (onUnreadable?: (org: SfdxUnreadableOrg) => void) => {
          unreadable.forEach((org) => onUnreadable?.(org));
          return orgs;
        }),
      } as unknown as HandlerDeps['sfdxBridge'];
    }

    const posted = (): Array<BaseMessage & { payload: Record<string, unknown> }> =>
      (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        ([m]) => m as BaseMessage & { payload: Record<string, unknown> },
      );
    const notifications = (): Array<{ level: string; message: string }> =>
      posted()
        .filter((m) => m.type === 'notification')
        .map((m) => m.payload as { level: string; message: string });

    const browserSignIn = createMsg('org:connect', {
      orgId: '',
      authMethod: 'oauth_web',
      alias: 'uat',
      loginUrl: 'https://test.salesforce.com',
    });

    /** A browser sign-in to the uat org, which the CLI shows as `shown` answers. */
    function signedInThroughTheBrowser(shown: () => Promise<unknown>): {
      listOrgs: ReturnType<typeof vi.fn>;
      findOrg: ReturnType<typeof vi.fn>;
    } {
      const listOrgs = vi.fn().mockResolvedValue([ALPHA, UAT]);
      const findOrg = vi.fn(shown);
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        loginWeb: vi.fn().mockResolvedValue({
          username: 'admin@uat.example',
          orgId: '00D000000000002AAA',
          instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
        }),
        listOrgs,
        findOrg,
      } as unknown as HandlerDeps['sfdxBridge'];
      return { listOrgs, findOrg };
    }

    it('registers through the browser the org signed in to alone, read with sf org display: no sf org list calls every org the CLI holds', async () => {
      const { listOrgs, findOrg } = signedInThroughTheBrowser(async () => UAT);

      await handler.handle(browserSignIn);

      expect(listOrgs).not.toHaveBeenCalled();
      expect(findOrg).toHaveBeenCalledWith('admin@uat.example');
      expect(deps.orgRegistry.saveOrg).toHaveBeenCalledTimes(1);
      expect(deps.orgRegistry.saveOrg).toHaveBeenCalledWith(UAT.org, UAT.credentials);
      const confirmed = posted().filter((m) => m.type === 'org:statusChanged');
      expect(confirmed).toHaveLength(1);
      expect(confirmed[0].correlationId).toBe('req-99');
      expect(confirmed[0].payload).toEqual({ orgId: '00D000000000002AAA', status: 'connected' });
      expect(notifications()).toEqual([
        expect.objectContaining({
          level: 'success',
          message: 'uat connected.',
          code: 'ORG_CONNECTED',
          params: { org: 'uat' },
        }),
      ]);
    });

    it('fails the browser sign-in, saying why, when the CLI gave no token for the org signed in to', async () => {
      signedInThroughTheBrowser(async () => {
        throw new PanelWordedError(
          'The Salesforce CLI gave no access token for admin@uat.example: sf did not answer within 30 s',
          { reason: UAT_UNREADABLE.said },
        );
      });

      await handler.handle(browserSignIn);

      expect(posted().some((m) => m.type === 'org:statusChanged')).toBe(false);
      expect(deps.orgRegistry.saveOrg).not.toHaveBeenCalled();
      const error = posted().find((m) => m.type === 'org:error');
      expect(error?.correlationId).toBe('req-99');
      expect(error?.payload).toMatchObject({
        code: 'OAUTH_WEB_FAILED',
        message:
          'The Salesforce CLI gave no access token for admin@uat.example: sf did not answer within 30 s',
        // Said by the page in its language, the username left out.
        failure: { code: 'notAddedCliHolds', reason: UAT_UNREADABLE.said },
      });
    });

    it('fails the browser sign-in when the CLI does not show the org signed in to as connected', async () => {
      signedInThroughTheBrowser(async () => undefined);

      await handler.handle(browserSignIn);

      expect(posted().some((m) => m.type === 'org:statusChanged')).toBe(false);
      expect(posted().find((m) => m.type === 'org:error')?.payload).toMatchObject({
        message:
          'Signed in as admin@uat.example, but "sf org display" does not show that org as connected.',
        failure: { code: 'notAddedCliHolds', reason: { code: 'notSaidConnected' } },
      });
    });

    it('imports the orgs the CLI gave a token for, and says which it left out and why', async () => {
      cliListing([ALPHA], [UAT_UNREADABLE]);

      await handler.handle(createMsg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));

      expect(deps.orgRegistry.saveOrg).toHaveBeenCalledTimes(1);
      expect(deps.orgRegistry.saveOrg).toHaveBeenCalledWith(ALPHA.org, ALPHA.credentials);
      expect(notifications()).toEqual([
        // Each under a code, with what the panel needs to word it.
        expect.objectContaining({
          level: 'success',
          message: 'Imported 1 org(s) from SF CLI.',
          code: 'ORGS_IMPORTED',
          params: { count: 1 },
        }),
        {
          level: 'warning',
          title: 'Import',
          message:
            'No access token from the Salesforce CLI, so not imported: uat (sf did not answer within 30 s — check the Salesforce CLI)',
          code: 'ORGS_NOT_IMPORTED',
          leftOut: [UAT_LEFT_OUT],
        },
      ]);
      expect(posted().find((m) => m.type === 'org:statusChanged')?.correlationId).toBe('req-99');
    });

    it('fails the import, saying why, when the CLI gave a token for none of the orgs it lists', async () => {
      cliListing([], [UAT_UNREADABLE]);

      await handler.handle(createMsg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));

      expect(deps.orgRegistry.saveOrg).not.toHaveBeenCalled();
      const error = posted().find((m) => m.type === 'org:error');
      expect(error?.payload).toMatchObject({
        code: 'SFDX_IMPORT_FAILED',
        message:
          'No access token from the Salesforce CLI, so not imported: uat (sf did not answer within 30 s — check the Salesforce CLI)',
        leftOut: [UAT_LEFT_OUT],
      });
    });
  });

  describe('an import of orgs the CLI cannot reach', () => {
    it('names them, with the CLI\'s reason, in place of "holds no connected org yet"', async () => {
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        listOrgs: vi.fn(async (onUnreadable?: (org: SfdxUnreadableOrg) => void) => {
          onUnreadable?.({
            username: 'old@acme.example',
            alias: 'acme-old',
            orgId: '00D000000000003AAA',
            reason: 'the CLI reports RefreshTokenAuthError',
            why: 'notConnected',
          });
          // No alias: named by its Organization Id, never by its username.
          onUnreadable?.({
            username: 'bare@acme.example',
            orgId: '00D000000000004AAA',
            reason: 'the CLI reports RefreshTokenAuthError',
            why: 'notConnected',
          });
          return [];
        }),
      } as unknown as HandlerDeps['sfdxBridge'];

      await handler.handle(createMsg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));

      const errors = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .filter((m) => m.type === 'org:error');
      expect(errors[0]?.payload).toMatchObject({
        code: 'SFDX_IMPORT_FAILED',
        message:
          'The Salesforce CLI cannot reach these orgs, so they were not imported: acme-old (the ' +
          'CLI reports RefreshTokenAuthError); 00D000000000004AAA (the CLI reports ' +
          'RefreshTokenAuthError). Log in to each again with the CLI, or use Log ' +
          'in with your browser; a scratch org past its date is gone, create a new one.',
      });
    });
  });

  it('sends the orgs an import found no way to back to the network, which a login goes through too', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn(async (onUnreadable?: (org: SfdxUnreadableOrg) => void) => {
        const left = { username: 'dev@acme.example', orgId: '', why: 'notConnected' } as const;
        onUnreadable?.({ ...left, alias: 'dev', reason: 'the CLI reports fetch failed' });
        onUnreadable?.({ ...left, alias: 'old', reason: 'the CLI reports RefreshTokenAuthError' });
        return [];
      }),
    } as unknown as HandlerDeps['sfdxBridge'];

    await handler.handle(createMsg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));

    const error = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .find((m) => m.type === 'org:error');
    expect(error?.payload['message']).toBe(
      'The Salesforce CLI found no way to these orgs, so they were not imported: dev (the CLI ' +
        'reports fetch failed). Check the network of this machine, or the proxy HTTPS_PROXY ' +
        'names, then import them again. The Salesforce CLI cannot reach these orgs, so they were ' +
        'not imported: old (the CLI reports RefreshTokenAuthError). Log in to each again with ' +
        'the CLI, or use Log in with your browser; a scratch org past its date is gone, create ' +
        'a new one.',
    );
    // What the panel words them by, in the language of the interface.
    expect(error?.payload['leftOut']).toEqual([
      { org: 'dev', reason: { text: 'the CLI reports fetch failed' }, next: 'checkNetwork' },
      { org: 'old', reason: { text: 'the CLI reports RefreshTokenAuthError' }, next: 'logIn' },
    ]);
  });

  it('tells the orgs of an import whose certificate is not recognized which variable has it taken', async () => {
    const reason = 'the certificate presented is not recognized, SELF_SIGNED_CERT_IN_CHAIN';
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn(async (onUnreadable?: (org: SfdxUnreadableOrg) => void) => {
        onUnreadable?.({
          username: 'dev@acme.example',
          orgId: '',
          alias: 'dev',
          why: 'notConnected',
          reason,
          said: { text: reason, code: 'certificateNotTrusted' },
        });
        return [];
      }),
    } as unknown as HandlerDeps['sfdxBridge'];

    await handler.handle(createMsg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));

    const error = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .find((m) => m.type === 'org:error');
    expect(error?.payload['message']).toMatch(
      /^A company proxy or an antivirus probably opens the connection to these orgs.*dev \(the certificate.*NODE_EXTRA_CA_CERTS .* Then import them again\.$/,
    );
    expect(error?.payload['message']).not.toMatch(/[Ll]og in/);
    expect(error?.payload['leftOut']).toMatchObject([{ org: 'dev', next: 'trustCertificate' }]);
  });

  describe('the Reconnect of one org whose login the CLI can no longer renew', () => {
    /** The CLI leaves the org asked for out, for `reason`. */
    const reconnect = async (
      reason: string,
      said?: SfdxUnreadableOrg['said'],
    ): Promise<Array<BaseMessage & { payload: object }>> => {
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        cliTimedOut: () => false,
        findOrgs: vi.fn(
          async (_users: string[], onUnreadable: (org: SfdxUnreadableOrg) => void) => {
            onUnreadable({
              username: 'dev@acme.example',
              alias: 'acme-dev',
              orgId: '00D000000000003AAA',
              reason,
              ...(said ? { said } : {}),
              why: 'notConnected',
            });
            return [];
          },
        ),
      } as unknown as HandlerDeps['sfdxBridge'];
      await handler.handle(
        createMsg('org:connect', {
          orgId: '',
          authMethod: 'sfdx_import',
          usernames: ['dev@acme.example'],
        }),
      );
      return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        ([m]) => m as BaseMessage & { payload: object },
      );
    };

    it('answers a code of its own, with no toast: the page opens the browser sign-in', async () => {
      const posted = await reconnect('the CLI reports RefreshTokenAuthError');

      expect(posted.find((m) => m.type === 'org:error')?.payload).toMatchObject({
        code: 'CLI_LOGIN_ENDED',
        message: CLI_LOGIN_ENDED_MESSAGE,
      });
      expect(posted.some((m) => m.type === 'notification')).toBe(false);
    });

    it('answers it for a scratch org whose session its org refuses, which the CLI says in no word', async () => {
      const reason = 'its login in the Salesforce CLI has ended';
      const posted = await reconnect(reason, { text: reason, code: 'loginEnded' });

      expect(posted.find((m) => m.type === 'org:error')?.payload).toMatchObject({
        code: 'CLI_LOGIN_ENDED',
      });
      expect(posted.some((m) => m.type === 'notification')).toBe(false);
      expect(posted.some((m) => m.type === 'org:statusChanged')).toBe(false);
    });

    it('does not say the login ended of an org the network did not reach', async () => {
      const reason = 'the CLI could not renew its session, and the org was not reached: timed out';
      const posted = await reconnect(reason, {
        text: reason,
        code: 'notReached',
        params: { why: 'the proxy answered HTTP 407' },
      });

      const error = posted.find((m) => m.type === 'org:error')?.payload;
      expect(error).toMatchObject({
        code: 'SFDX_IMPORT_FAILED',
        leftOut: [{ org: 'acme-dev', next: 'checkNetwork' }],
      });
      expect(JSON.stringify(error)).not.toContain('Log in to each again');
    });

    it('keeps the words of a scratch org past its date, which no login brings back', async () => {
      const posted = await reconnect('a scratch org that expired on 2026-10-01');

      const error = posted.find((m) => m.type === 'org:error')?.payload;
      expect(error).toMatchObject({ code: 'SFDX_IMPORT_FAILED' });
      expect(JSON.stringify(error)).toContain('expired on 2026-10-01');
      expect(JSON.stringify(error)).toContain('create a new one');
    });

    it('sends the log-in advice to an org out of reach, the new-org one to an expired scratch org alone', async () => {
      const expired = {
        text: 'a scratch org that expired on 2026-10-01',
        code: 'scratchExpired',
        params: { date: '2026-10-01' },
      } as const;
      const deleted = {
        text: 'Salesforce says this scratch org was deleted',
        code: 'scratchGone',
      } as const;
      const refused = {
        text: 'the CLI reports DomainNotFoundError',
        code: 'cliStatus',
        params: { status: 'DomainNotFoundError' },
      } as const;

      for (const [said, next] of [
        [expired, 'createNew'],
        [deleted, 'createNew'],
        [refused, 'logIn'],
      ] as const) {
        (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mockClear();
        const posted = await reconnect(said.text, said);
        const leftOut = [{ org: 'acme-dev', reason: said, next }];
        const error = posted.find((m) => m.type === 'org:error')?.payload;
        expect(error).toMatchObject({ leftOut });
        expect(JSON.stringify(error)).toContain(
          next === 'logIn' ? 'Log in to each again' : 'Create a new one, then import it.',
        );
        if (next === 'createNew') expect(JSON.stringify(error)).not.toContain('Log in');
        expect(posted.find((m) => m.type === 'notification')?.payload).toMatchObject({
          code: 'ORGS_NOT_IMPORTED',
          leftOut,
        });
      }
    });
  });

  describe('org:open-in-browser', () => {
    let open: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      open = vi.fn().mockResolvedValue({ status: 'opened' });
      handler = new OrgHandler(deps, { browser: { open } as unknown as ExternalBrowserAdapter });
    });

    /** Have the registry hold one org, `org-1`, at `instanceUrl`. */
    function registerOrg(instanceUrl: string): void {
      (deps.orgManager.getOrg as ReturnType<typeof vi.fn>).mockImplementation((id: string) =>
        id === 'org-1' ? { id: 'org-1', alias: 'dev', instanceUrl } : undefined,
      );
    }

    function posted(): BaseMessage[] {
      return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
        (call) => call[0] as BaseMessage,
      );
    }

    it('opens the bare https instance URL of a known org, and says it opened', async () => {
      registerOrg('https://example-dev.my.salesforce.com');

      expect(await handler.handle(createMsg('org:open-in-browser', { orgId: 'org-1' }))).toBe(true);

      expect(open).toHaveBeenCalledWith('https://example-dev.my.salesforce.com/');
      expect(posted()).toEqual([
        expect.objectContaining({
          type: 'org:open-in-browser:response',
          correlationId: 'req-99',
          payload: { status: 'opened' },
        }),
      ]);
    });

    it('carries a browser that did not open on the response, not as a refusal', async () => {
      registerOrg('https://example-dev.my.salesforce.com');
      open.mockResolvedValue({ status: 'error', message: 'VS Code did not open the page.' });

      await handler.handle(createMsg('org:open-in-browser', { orgId: 'org-1' }));

      expect(posted()[0]).toMatchObject({
        type: 'org:open-in-browser:response',
        payload: { status: 'error', message: 'VS Code did not open the page.' },
      });
    });

    it.each([
      ['javascript:', 'javascript:alert(1)'],
      ['http:', 'http://example-dev.my.salesforce.com'],
      ['file:', 'file:///etc/passwd'],
    ])('refuses a %s instance URL and opens nothing', async (_scheme, instanceUrl) => {
      registerOrg(instanceUrl);

      await handler.handle(createMsg('org:open-in-browser', { orgId: 'org-1' }));

      expect(open).not.toHaveBeenCalled();
      expect(posted()).toEqual([
        expect.objectContaining({
          type: 'org:error',
          correlationId: 'req-99',
          payload: expect.objectContaining({ code: 'INVALID_INSTANCE_URL' }),
        }),
      ]);
    });

    it('refuses an instance URL that does not parse, and opens nothing', async () => {
      registerOrg('not a url');

      await handler.handle(createMsg('org:open-in-browser', { orgId: 'org-1' }));

      expect(open).not.toHaveBeenCalled();
      expect(posted()[0]).toMatchObject({
        type: 'org:error',
        payload: { code: 'INVALID_INSTANCE_URL' },
      });
    });

    it('answers an id no org has with ORG_NOT_FOUND', async () => {
      registerOrg('https://example-dev.my.salesforce.com');

      await handler.handle(createMsg('org:open-in-browser', { orgId: 'org-404' }));

      expect(open).not.toHaveBeenCalled();
      expect(posted()[0]).toMatchObject({
        type: 'org:error',
        correlationId: 'req-99',
        payload: { code: 'ORG_NOT_FOUND' },
      });
    });

    it('refuses an address sent by the page, never reading it', async () => {
      registerOrg('https://example-dev.my.salesforce.com');

      await handler.handle(
        createMsg('org:open-in-browser', { orgId: 'org-1', url: 'https://elsewhere.example' }),
      );

      expect(open).not.toHaveBeenCalled();
      expect(posted()[0]).toMatchObject({
        type: 'org:error',
        payload: { code: 'INVALID_PAYLOAD' },
      });
    });
  });

  describe('payload validation', () => {
    it('rejects org:disconnect without orgId (INVALID_PAYLOAD)', async () => {
      const result = await handler.handle(createMsg('org:disconnect', {}));
      expect(result).toBe(true);

      const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(response.type).toBe('org:error');
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
      expect(deps.orgRegistry.removeOrg).not.toHaveBeenCalled();
    });

    it('rejects org:connect without authMethod (INVALID_PAYLOAD)', async () => {
      const result = await handler.handle(createMsg('org:connect', { orgId: '' }));
      expect(result).toBe(true);

      const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(response.type).toBe('org:error');
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
    });
  });
});

/*
 * An org the CLI lists without an edition: `@salesforce/core` writes the
 * edition into an auth file only once it has read the org's own record, and
 * an older file holds none. The CLI's listing then typed the org as a
 * production org, and so it stayed — a Developer Edition org asked about
 * before every write and refused every cleanup — until it was reconnected.
 */
describe('OrgHandler — an import of an org the CLI gives no edition for', () => {
  const ORG_ID = '00D000000000007AAA';
  const INSTANCE = 'https://acme-dev-ed.develop.my.salesforce.com';

  /** The org as the bridge maps a listing entry with no `orgEdition`: production, red. */
  function listedWithoutEdition(): { org: SalesforceOrg; credentials: Record<string, string> } {
    return {
      org: {
        id: ORG_ID,
        alias: 'dev-ed',
        username: 'admin@dev-ed.example',
        instanceUrl: INSTANCE,
        orgId: ORG_ID,
        orgType: 'Production',
        authMethod: 'sfdx_import',
        safetyTier: OrgSafetyTier.CRITICAL,
        appearance: { color: PRODUCTION_ORG_COLOR, icon: 'cloud', position: 0 },
        metadata: { apiVersion: '62.0', edition: '' },
        status: 'connected',
        lastConnected: '2026-10-23T09:00:00.000Z',
        tags: [],
      },
      credentials: {
        loginUrl: INSTANCE,
        accessToken: `${ORG_ID}!session`,
        instanceUrl: INSTANCE,
        username: 'admin@dev-ed.example',
      },
    };
  }

  /** An org that answers what it is as `Organization` holds it. */
  function answering(row: { IsSandbox: boolean; OrganizationType?: string }) {
    const query = vi.fn(async (soql: string) => ({
      records: soql.startsWith('SELECT Id, IsSandbox')
        ? [{ Id: ORG_ID, IsSandbox: row.IsSandbox }]
        : [{ OrganizationType: row.OrganizationType }],
    }));
    return { connectTo: vi.fn(async () => ({ query }) as never), query };
  }

  /** A real registry over one store, the import run through `connectTo`. */
  async function importWith(
    connectTo: ReturnType<typeof answering>['connectTo'],
    stored?: SalesforceOrg,
  ): Promise<{ orgManager: OrgManager; configStore: ConfigStore }> {
    const deps = createMockDeps();
    const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    const secretVault = {
      storeObject: vi.fn().mockResolvedValue(undefined),
    } as unknown as HandlerDeps['secretVault'];
    const orgManager = new OrgManager();
    const orgRegistry = new OrgRegistry(configStore, secretVault, orgManager);
    if (stored) {
      configStore.set(`org.${stored.id}`, stored, 'orgs');
      orgRegistry.loadAll();
    }
    Object.assign(deps, { configStore, secretVault, orgManager, orgRegistry });
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockResolvedValue([listedWithoutEdition()]),
    } as unknown as HandlerDeps['sfdxBridge'];
    const handler = new OrgHandler(deps, { connectTo });
    await handler.handle(createMsg('org:connect', { orgId: '', authMethod: 'sfdx_import' }));
    return { orgManager, configStore };
  }

  it('saves a Developer Edition org as the development org it says it is, its edition kept', async () => {
    const org = answering({ IsSandbox: false, OrganizationType: 'Developer Edition' });

    const { orgManager, configStore } = await importWith(org.connectTo);

    expect(org.connectTo).toHaveBeenCalledWith({
      instanceUrl: INSTANCE,
      accessToken: `${ORG_ID}!session`,
      version: '62.0',
    });
    expect(orgManager.getOrg(ORG_ID)).toMatchObject({
      orgType: 'Developer',
      safetyTier: OrgSafetyTier.LOW,
      appearance: expect.objectContaining({ color: DEVELOPMENT_ORG_COLOR }),
      metadata: expect.objectContaining({ edition: 'Developer Edition' }),
    });
    expect(configStore.get<SalesforceOrg>(`org.${ORG_ID}`)?.orgType).toBe('Developer');
  });

  it('keeps a production org one, its edition kept for the registry', async () => {
    const org = answering({ IsSandbox: false, OrganizationType: 'Enterprise Edition' });

    const { orgManager } = await importWith(org.connectTo);

    expect(orgManager.getOrg(ORG_ID)).toMatchObject({
      orgType: 'Production',
      safetyTier: OrgSafetyTier.CRITICAL,
      appearance: expect.objectContaining({ color: PRODUCTION_ORG_COLOR }),
      metadata: expect.objectContaining({ edition: 'Enterprise Edition' }),
    });
  });

  it('saves a sandbox the CLI did not flag as the sandbox it says it is', async () => {
    const org = answering({ IsSandbox: true });

    const { orgManager } = await importWith(org.connectTo);

    expect(orgManager.getOrg(ORG_ID)).toMatchObject({
      orgType: 'Sandbox',
      safetyTier: OrgSafetyTier.MEDIUM,
    });
    expect(org.query).toHaveBeenCalledTimes(1);
  });

  it('keeps the org a production org when it cannot be asked, and imports it all the same', async () => {
    const connectTo = vi.fn(async () => {
      throw new Error('INVALID_SESSION_ID: Session expired or invalid');
    });

    const { orgManager } = await importWith(connectTo as never);

    expect(orgManager.getOrg(ORG_ID)).toMatchObject({
      orgType: 'Production',
      metadata: expect.objectContaining({ edition: '' }),
    });
  });

  it('asks nothing of an org the CLI gave an edition for', async () => {
    const org = answering({ IsSandbox: false, OrganizationType: 'Developer Edition' });
    const deps = createMockDeps();
    const listed = listedWithoutEdition();
    listed.org.metadata.edition = 'Enterprise Edition';
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockResolvedValue([listed]),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps, { connectTo: org.connectTo }).handle(
      createMsg('org:connect', { orgId: '', authMethod: 'sfdx_import' }),
    );

    expect(org.connectTo).not.toHaveBeenCalled();
    expect(deps.orgRegistry.saveOrg).toHaveBeenCalledWith(listed.org, listed.credentials);
  });

  it('drops the production red an earlier import gave the org once it is retyped, and keeps a colour the user picked', async () => {
    const earlier = listedWithoutEdition().org;
    const org = answering({ IsSandbox: false, OrganizationType: 'Developer Edition' });

    const red = await importWith(org.connectTo, earlier);
    expect(red.orgManager.getOrg(ORG_ID)?.appearance.color).toBe(DEVELOPMENT_ORG_COLOR);

    const picked = await importWith(org.connectTo, {
      ...earlier,
      appearance: { ...earlier.appearance, color: '#22aa66' },
    });
    expect(picked.orgManager.getOrg(ORG_ID)?.appearance.color).toBe('#22aa66');
  });
});
