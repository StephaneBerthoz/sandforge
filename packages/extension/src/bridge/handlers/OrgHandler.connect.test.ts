import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OrgHandler } from './OrgHandler';
import type { HandlerDeps } from './HandlerTypes';
import type { InboundRequest } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';

/**
 * Every branch of `org:connect` must answer the request the webview correlated
 * on.
 *
 * OrgManagerPage opens the mutation on `org:statusChanged` and
 * useMessageResponse drops anything whose correlationId is not the request id,
 * so a `notification` is not an answer. Nine of the ten branches returned after
 * a fire-and-forget toast, and `handleOAuthWeb` could not answer at all — it
 * never received the request message. The mutation then ended only on its own
 * 30 s timeout, during which all five auth buttons stayed disabled.
 */

/** The two channels that terminate an org:connect round trip. */
const TERMINAL = new Set(['org:statusChanged', 'org:error']);

function createDeps(overrides: Partial<HandlerDeps> = {}): HandlerDeps {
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
      removeOrg: vi.fn().mockResolvedValue(undefined),
    } as unknown as HandlerDeps['orgRegistry'],
    configStore: {} as HandlerDeps['configStore'],
    secretVault: {} as HandlerDeps['secretVault'],
    authProvider: {} as HandlerDeps['authProvider'],
    sfdxBridge: {} as HandlerDeps['sfdxBridge'],
    nextId: vi.fn().mockReturnValue('gen-id'),
    ...overrides,
  };
}

function connectMsg(payload: Record<string, unknown>): InboundRequest & { payload: unknown } {
  // orgId is required by orgConnectPayloadSchema; the webview sends '' for a
  // fresh connection, so the fixture must too or validation short-circuits.
  return inboundRequest({
    id: 'req-connect',
    type: 'org:connect',
    timestamp: Date.now(),
    payload: { orgId: '', ...payload },
  });
}

/** The correlated terminal replies posted for one connect attempt. */
function terminalReplies(deps: HandlerDeps): { type: string; correlationId?: string }[] {
  const calls = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls;
  return calls
    .map((c) => c[0] as { type: string; correlationId?: string })
    .filter((m) => TERMINAL.has(m.type));
}

describe('org:connect answers on every branch', () => {
  let deps: HandlerDeps;

  beforeEach(() => {
    deps = createDeps();
  });

  it('answers when the SF CLI is missing', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(false),
      cliTimedOut: () => false,
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps).handle(connectMsg({ authMethod: 'sfdx_import' }));

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:error');
    expect(replies[0].correlationId).toBe('req-connect');
  });

  it.each([
    ['sfdx_import', {}],
    ['oauth_web', { loginUrl: 'https://login.salesforce.com' }],
  ])('keeps the missing-CLI toast up with a link to install it (%s)', async (authMethod, extra) => {
    // The toast dismissed itself after five seconds with an install URL
    // nobody could click, on the first screen a new user sees.
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(false),
      cliTimedOut: () => false,
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps).handle(connectMsg({ authMethod, ...extra }));

    const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[0] as { type: string; payload: Record<string, unknown> },
    );
    const toast = posted.find((m) => m.type === 'notification');
    expect(toast).toBeDefined();
    expect(toast?.payload).not.toHaveProperty('autoDismissMs');
    expect(toast?.payload.actions).toEqual([
      expect.objectContaining({ url: 'https://developer.salesforce.com/tools/salesforcecli' }),
    ]);
    // The banner recognises the failure by this sentence.
    const error = posted.find((m) => m.type === 'org:error');
    expect(error?.payload.message).toBe('Salesforce CLI (sf) not found on PATH.');
  });

  it('answers when the CLI reports no connected orgs', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockResolvedValue([]),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps).handle(connectMsg({ authMethod: 'sfdx_import' }));

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:error');
    expect(replies[0].correlationId).toBe('req-connect');
  });

  it('keeps the no-orgs toast up, as information, and sends the user to the browser login, not to a terminal', async () => {
    // The toast was gone after five seconds, and the banner that outlives it
    // said only "No connected orgs found in SF CLI." — the one step that fixes
    // it was in the toast alone. Then both named `sf org login web`, which the
    // button next to them runs, under a name no button had: OAuth (Web). A CLI
    // holding no org is how a first run starts, not a failure.
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockResolvedValue([]),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps).handle(connectMsg({ authMethod: 'sfdx_import' }));

    const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[0] as { type: string; payload: Record<string, unknown> },
    );
    const toast = posted.find((m) => m.type === 'notification');
    expect(toast?.payload).not.toHaveProperty('autoDismissMs');
    expect(toast?.payload.level).toBe('info');
    expect(toast?.payload.message).toMatch(/Log in with your browser/);
    expect(toast?.payload.message).not.toMatch(/OAuth/);
    expect(toast?.payload.message).not.toMatch(/sf org login/);
    const error = posted.find((m) => m.type === 'org:error');
    expect(error?.payload.message).toBe(toast?.payload.message);
    // The page opens the browser sign-in on this code.
    expect(error?.payload.code).toBe('NO_CLI_ORGS');
    // And the panel words the toast on it: the banner under it was in the
    // reader's language, the toast in English.
    expect(toast?.payload.code).toBe('NO_CLI_ORGS');
  });

  it('tells the Organizations page whether the CLI answers and how many orgs it holds', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps, { countCliOrgs: () => Promise.resolve(3) }).handle({
      id: 'req-cli',
      type: 'org:cli-status',
      timestamp: Date.now(),
    } as never);

    const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[0] as { type: string; correlationId?: string; payload: Record<string, unknown> },
    );
    expect(posted).toEqual([
      expect.objectContaining({
        type: 'org:cli-status:response',
        correlationId: 'req-cli',
        payload: { available: true, cli: 'found', orgCount: 3 },
      }),
    ]);
  });

  it('says the CLI is missing rather than failing when it cannot be run', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockRejectedValue(new Error('spawn sf ENOENT')),
      cliTimedOut: () => false,
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps, { countCliOrgs: () => Promise.reject(new Error('EACCES')) }).handle({
      id: 'req-cli',
      type: 'org:cli-status',
      timestamp: Date.now(),
    } as never);

    const reply = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      payload: Record<string, unknown>;
    };
    expect(reply.payload).toEqual({ available: false, cli: 'missing', orgCount: 0 });
  });

  describe('a CLI that is there and does not answer in time', () => {
    beforeEach(() => {
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(false),
        cliTimedOut: () => true,
      } as unknown as HandlerDeps['sfdxBridge'];
    });

    it('is said to be slow when the page asks, not missing', async () => {
      await new OrgHandler(deps, { countCliOrgs: () => Promise.resolve(1) }).handle({
        id: 'req-cli',
        type: 'org:cli-status',
        timestamp: Date.now(),
      } as never);

      const reply = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
        payload: Record<string, unknown>;
      };
      expect(reply.payload).toEqual({ available: false, cli: 'timedOut', orgCount: 1 });
    });

    it.each(['sfdx_import', 'oauth_web'])(
      'refuses a connection by a code of its own, with nothing to install (%s)',
      async (authMethod) => {
        await new OrgHandler(deps, { listCliOrgs: async () => [] }).handle(
          connectMsg({ authMethod }),
        );

        const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
          (c) => c[0] as { type: string; payload: Record<string, unknown> },
        );
        expect(posted.find((m) => m.type === 'org:error')?.payload.code).toBe('SF_CLI_TIMED_OUT');
        const toast = posted.find((m) => m.type === 'notification');
        expect(toast?.payload.message).toContain('did not answer within 30 seconds');
        expect(toast?.payload).not.toHaveProperty('actions');
      },
    );
  });

  it('answers on a successful SF CLI import', async () => {
    // This one used to post org:list:response, a channel the mutation does not
    // listen on — so a SUCCESSFUL import still froze the banner for 30 s.
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockResolvedValue([{ org: { id: 'org-7' }, credentials: {} }]),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps).handle(connectMsg({ authMethod: 'sfdx_import' }));

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:statusChanged');
    expect(replies[0].correlationId).toBe('req-connect');
  });

  it('answers when the CLI throws', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      listOrgs: vi.fn().mockRejectedValue(new Error('sf exploded')),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps).handle(connectMsg({ authMethod: 'sfdx_import' }));

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:error');
  });

  it('answers on OAuth web success', async () => {
    // handleOAuthWeb did not even receive the request message, so no branch of
    // it could build a correlated reply.
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      loginWeb: vi.fn().mockResolvedValue({
        username: 'admin@example.com',
        orgId: 'org-9',
        instanceUrl: 'https://acme.my.salesforce.com',
      }),
      findOrg: vi.fn().mockResolvedValue({
        org: { id: 'org-9', orgId: 'org-9', alias: 'acme' },
        credentials: {},
      }),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps).handle(connectMsg({ authMethod: 'oauth_web' }));

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:statusChanged');
    expect(replies[0].correlationId).toBe('req-connect');
  });

  it('saves an org signed in by the browser marked a Dev Hub when the file the sign-in wrote says it is one', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      loginWeb: vi.fn().mockResolvedValue({
        username: 'hub@example.com',
        orgId: '00D000000000009AAA',
        instanceUrl: 'https://hub.my.salesforce.com',
      }),
      findOrg: vi.fn().mockResolvedValue({
        org: {
          id: '00D000000000009AAA',
          orgId: '00D000000000009AAA',
          alias: 'hub',
          username: 'hub@example.com',
          orgType: 'Developer',
          metadata: { apiVersion: '62.0', edition: 'Developer Edition' },
        },
        credentials: {},
      }),
    } as unknown as HandlerDeps['sfdxBridge'];
    const hubOnFile = {
      orgId: '00D000000000009AAA',
      username: 'hub@example.com',
      host: 'hub.my.salesforce.com',
      presumed: 'developer' as const,
      devHub: true as const,
      writtenAt: 0,
    };

    await new OrgHandler(deps, { listCliOrgs: async () => [hubOnFile] }).handle(
      connectMsg({ authMethod: 'oauth_web' }),
    );

    expect(deps.orgRegistry.saveOrg).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: '00D000000000009AAA', devHub: true }),
      expect.anything(),
    );
  });

  it('answers when OAuth web fails', async () => {
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      loginWeb: vi.fn().mockRejectedValue(new Error('browser closed')),
    } as unknown as HandlerDeps['sfdxBridge'];

    await new OrgHandler(deps).handle(connectMsg({ authMethod: 'oauth_web' }));

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:error');
  });

  it('ends the browser sign-in it is told to cancel, and answers CANCELLED without a toast', async () => {
    let signal: AbortSignal | undefined;
    const findOrg = vi.fn();
    deps.sfdxBridge = {
      isCliAvailable: vi.fn().mockResolvedValue(true),
      // As the bridge does: it waits for the browser until its signal ends the run.
      loginWeb: vi.fn(
        (_alias: string, _url: string, stop: AbortSignal) =>
          new Promise((_resolve, reject) => {
            signal = stop;
            stop.addEventListener('abort', () => reject(new Error('sf did not finish')));
          }),
      ),
      findOrg,
    } as unknown as HandlerDeps['sfdxBridge'];
    const handler = new OrgHandler(deps);

    const signIn = handler.handle(connectMsg({ authMethod: 'oauth_web' }));
    await vi.waitFor(() => expect(signal).toBeDefined());
    await handler.handle(
      inboundRequest({
        id: 'req-cancel',
        type: 'org:connect:cancel',
        timestamp: Date.now(),
        payload: { requestId: 'req-connect' },
      }),
    );
    await signIn;

    expect(signal?.aborted).toBe(true);
    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({
      type: 'org:error',
      correlationId: 'req-connect',
      payload: { code: 'CANCELLED' },
    });
    expect(findOrg).not.toHaveBeenCalled();
    const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map(
      ([message]) => (message as { type: string }).type,
    );
    expect(posted).not.toContain('notification');
  });

  it.each(['the org is read', 'the files of the CLI are read'])(
    'adds no org when the cancel lands as %s, after the browser sign-in ended',
    async (when) => {
      let cancel = async (): Promise<void> => undefined;
      const found = {
        org: { id: 'org-new', orgId: '00D000000000009AAA', username: 'user@example.com' },
        credentials: {},
      };
      deps.sfdxBridge = {
        isCliAvailable: vi.fn().mockResolvedValue(true),
        loginWeb: vi.fn().mockResolvedValue({ username: 'user@example.com' }),
        findOrg: vi.fn(async () => {
          if (when === 'the org is read') await cancel();
          return found;
        }),
      } as unknown as HandlerDeps['sfdxBridge'];
      const handler = new OrgHandler(deps, {
        listCliOrgs: async () => {
          await cancel();
          return [];
        },
      });
      cancel = async () => {
        await handler.handle(
          inboundRequest({
            id: 'req-cancel',
            type: 'org:connect:cancel',
            timestamp: Date.now(),
            payload: { requestId: 'req-connect' },
          }),
        );
      };

      await handler.handle(connectMsg({ authMethod: 'oauth_web' }));

      expect(deps.orgRegistry.saveOrg).not.toHaveBeenCalled();
      expect(terminalReplies(deps)).toEqual([
        expect.objectContaining({
          type: 'org:error',
          payload: expect.objectContaining({ code: 'CANCELLED' }),
        }),
      ]);
    },
  );

  it('answers when credentials are missing', async () => {
    await new OrgHandler(deps).handle(connectMsg({ authMethod: 'usernamePassword' }));

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:error');
  });

  it('answers when authentication is rejected', async () => {
    deps.authProvider = {
      authenticate: vi.fn().mockResolvedValue({ success: false, error: 'bad password' }),
    } as unknown as HandlerDeps['authProvider'];

    await new OrgHandler(deps).handle(
      connectMsg({
        authMethod: 'usernamePassword',
        username: 'u@e.com',
        password: 'p',
      }),
    );

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:error');
  });

  it('says what kept a password sign-in from Salesforce, for the page to word it', async () => {
    const cause = Object.assign(
      new Error('request to https://login.example.test/ failed, reason: self-signed certificate'),
      { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' },
    );
    deps.authProvider = {
      authenticate: vi
        .fn()
        .mockResolvedValue({ success: false, error: `Login failed: ${cause.message}`, cause }),
    } as unknown as HandlerDeps['authProvider'];

    await new OrgHandler(deps).handle(
      connectMsg({ authMethod: 'usernamePassword', username: 'u@e.com', password: 'p' }),
    );

    expect(terminalReplies(deps)).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          code: 'AUTH_FAILED',
          failure: {
            code: 'salesforceNotReached',
            reason: {
              text: 'the certificate presented is not recognized, DEPTH_ZERO_SELF_SIGNED_CERT',
              code: 'certificateNotTrusted',
            },
          },
        }) as unknown,
      }),
    ]);
  });

  it('answers when the login URL is not HTTPS', async () => {
    await new OrgHandler(deps).handle(
      connectMsg({
        authMethod: 'usernamePassword',
        username: 'u@e.com',
        password: 'p',
        loginUrl: 'http://login.salesforce.com',
      }),
    );

    const replies = terminalReplies(deps);
    expect(replies).toHaveLength(1);
    expect(replies[0].type).toBe('org:error');
  });
});
