import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, SalesforceOrg } from '@sandforge/shared';
import { OrgSafetyTier } from '@sandforge/shared';
import { OrgHandler } from './OrgHandler';
import type { HandlerDeps } from './HandlerTypes';
import { inboundRequest } from '../../test/mockFactories.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { ConfigStore } from '../../core/storage/ConfigStore';
import { OrgManager } from '../../core/connection/OrgManager';
import { OrgRegistry } from '../../core/connection/OrgRegistry';
import type { CliOrgOnFile } from '../../core/connection/sfCliOrgs';
import type { SfdxImportResult, SfdxUnreadableOrg } from '../../core/connection/SfdxBridge';

/*
 * An import from the Salesforce CLI brought in every org it held at one
 * click, production orgs included. A CLI that holds more than one org is
 * answered with the list to choose from, and only the orgs ticked are
 * imported, each found alone.
 */

/** An org as the CLI's files list it. */
function onFile(
  username: string,
  presumed: CliOrgOnFile['presumed'],
  extra: Partial<CliOrgOnFile> = {},
): CliOrgOnFile {
  return {
    orgId: `00D${username.length}0000000${presumed.length}AAA`,
    username,
    host: `${username.split('@')[0]}.my.salesforce.com`,
    presumed,
    writtenAt: 0,
    ...extra,
  };
}

/** An org as the bridge hands it over once found: mapped, with a usable token. */
function found(
  username: string,
  orgId: string,
  orgType: SalesforceOrg['orgType'],
): SfdxImportResult {
  const instanceUrl = `https://${username.split('@')[0]}.example.test`;
  return {
    org: {
      id: orgId,
      alias: username,
      username,
      instanceUrl,
      orgId,
      orgType,
      authMethod: 'sfdx_import',
      safetyTier: orgType === 'Production' ? OrgSafetyTier.CRITICAL : OrgSafetyTier.LOW,
      appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
      metadata: {
        apiVersion: '62.0',
        edition: orgType === 'Developer' ? 'Developer Edition' : '',
      },
      status: 'connected',
      lastConnected: '2026-12-05T08:00:00.000Z',
      tags: [],
    },
    credentials: { loginUrl: instanceUrl, instanceUrl, accessToken: 'tok', username },
  };
}

interface Harness {
  deps: HandlerDeps;
  orgManager: OrgManager;
  bridge: {
    isCliAvailable: ReturnType<typeof vi.fn>;
    listOrgs: ReturnType<typeof vi.fn>;
    findOrgs: ReturnType<typeof vi.fn>;
  };
  posted: () => Array<BaseMessage & { payload: Record<string, unknown> }>;
}

/** A real registry over an in-memory store, and a bridge that finds `byUser`. */
function harness(byUser: Record<string, SfdxImportResult> = {}): Harness {
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  const secretVault = {
    storeObject: vi.fn().mockResolvedValue(undefined),
  } as unknown as HandlerDeps['secretVault'];
  const orgManager = new OrgManager();
  const orgRegistry = new OrgRegistry(configStore, secretVault, orgManager);
  const bridge = {
    isCliAvailable: vi.fn().mockResolvedValue(true),
    cliTimedOut: () => false,
    listOrgs: vi.fn().mockResolvedValue(Object.values(byUser)),
    findOrgs: vi.fn(async (usernames: string[], onUnreadable?: (org: SfdxUnreadableOrg) => void) =>
      usernames.flatMap((username) => {
        const result = byUser[username];
        if (!result) {
          onUnreadable?.({
            username,
            orgId: '',
            reason: 'the Salesforce CLI no longer holds this user',
            why: 'notConnected',
          });
        }
        return result ? [result] : [];
      }),
    ),
  };
  const postToWebview = vi.fn();
  const deps: HandlerDeps = {
    log: vi.fn(),
    broker: { postToWebview } as unknown as HandlerDeps['broker'],
    stateSync: { updateState: vi.fn() } as unknown as HandlerDeps['stateSync'],
    orgManager,
    orgRegistry,
    configStore,
    secretVault,
    authProvider: {} as HandlerDeps['authProvider'],
    sfdxBridge: bridge as unknown as HandlerDeps['sfdxBridge'],
    nextId: vi.fn().mockReturnValue('gen-id'),
  };
  return {
    deps,
    orgManager,
    bridge,
    posted: () =>
      postToWebview.mock.calls.map(
        ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
      ),
  };
}

function importMsg(payload: Record<string, unknown> = {}) {
  return inboundRequest({
    id: 'req-import',
    type: 'org:connect',
    timestamp: Date.now(),
    payload: { orgId: '', authMethod: 'sfdx_import', ...payload },
  });
}

/** The handler, with the CLI's files listing `files`. */
function handlerOf(h: Harness, files: CliOrgOnFile[]): OrgHandler {
  return new OrgHandler(h.deps, {
    listCliOrgs: async () => files,
    readSandboxTypes: async () => undefined,
    // No org is called here, whatever a mutant would import.
    connectTo: async () => {
      throw new Error('no org is called in this test');
    },
  });
}

describe('an import from a CLI that holds more than one org', () => {
  let h: Harness;

  beforeEach(() => {
    h = harness();
  });

  it('imports nothing, calls no org, and answers with the orgs to choose from', async () => {
    const files = [
      onFile('scratch@acme.test', 'scratch', { alias: 'feature-x' }),
      onFile('admin@client.test', 'production'),
      onFile('dev@acme.test', 'developer'),
    ];

    await handlerOf(h, files).handle(importMsg());

    expect(h.bridge.listOrgs).not.toHaveBeenCalled();
    expect(h.bridge.findOrgs).not.toHaveBeenCalled();
    expect(h.bridge.isCliAvailable).not.toHaveBeenCalled();
    expect(h.orgManager.getAllOrgs()).toEqual([]);
    const [answer] = h.posted();
    expect(answer.type).toBe('org:cli-orgs');
    expect(answer.correlationId).toBe('req-import');
    expect(answer.payload.orgs).toEqual([
      {
        username: 'scratch@acme.test',
        alias: 'feature-x',
        host: 'scratch.my.salesforce.com',
        presumed: 'scratch',
        registered: false,
      },
      {
        username: 'admin@client.test',
        host: 'admin.my.salesforce.com',
        presumed: 'production',
        registered: false,
      },
      {
        username: 'dev@acme.test',
        host: 'dev.my.salesforce.com',
        presumed: 'developer',
        registered: false,
      },
    ]);
    // Nothing in the answer the CLI's file holds beside what the list shows.
    expect(JSON.stringify(answer.payload)).not.toMatch(/orgId|writtenAt|00D/);
  });

  it('says which of them SandForge already holds', async () => {
    const dev = found('dev@acme.test', '00D000000000001AAA', 'Developer');
    await h.deps.orgRegistry.saveOrg(dev.org, dev.credentials);

    await handlerOf(h, [
      onFile('dev@acme.test', 'developer', { orgId: '00D000000000001AAA' }),
      onFile('qa@acme.test', 'sandbox'),
    ]).handle(importMsg());

    const [answer] = h.posted();
    expect(
      (answer.payload.orgs as Array<{ username: string; registered: boolean }>).map((org) => [
        org.username,
        org.registered,
      ]),
    ).toEqual([
      ['dev@acme.test', true],
      ['qa@acme.test', false],
    ]);
  });

  it('imports as before from a CLI that holds one org, or none', async () => {
    h = harness({ 'dev@acme.test': found('dev@acme.test', '00D000000000001AAA', 'Developer') });

    await handlerOf(h, [onFile('dev@acme.test', 'developer')]).handle(importMsg());

    expect(h.bridge.listOrgs).toHaveBeenCalledTimes(1);
    expect(h.orgManager.getAllOrgs().map((org) => org.orgId)).toEqual(['00D000000000001AAA']);
    expect(h.posted().map((m) => m.type)).toContain('org:statusChanged');
  });
});

describe('an import of the orgs ticked', () => {
  it('imports those, each found alone, and no other org the CLI holds', async () => {
    const h = harness({
      'scratch@acme.test': found('scratch@acme.test', '00D000000000001AAA', 'Scratch'),
      'dev@acme.test': found('dev@acme.test', '00D000000000002AAA', 'Developer'),
      'admin@client.test': found('admin@client.test', '00D000000000003AAA', 'Production'),
    });
    const files = [
      onFile('scratch@acme.test', 'scratch'),
      onFile('dev@acme.test', 'developer'),
      onFile('admin@client.test', 'production'),
    ];

    await handlerOf(h, files).handle(
      importMsg({ usernames: ['scratch@acme.test', 'dev@acme.test'] }),
    );

    expect(
      h.orgManager
        .getAllOrgs()
        .map((org) => org.username)
        .sort(),
    ).toEqual(['dev@acme.test', 'scratch@acme.test']);
    expect(h.bridge.findOrgs).toHaveBeenCalledWith(
      ['scratch@acme.test', 'dev@acme.test'],
      expect.any(Function),
    );
    expect(h.bridge.listOrgs).not.toHaveBeenCalled();
    const ack = h.posted().find((m) => m.type === 'org:statusChanged');
    expect(ack?.correlationId).toBe('req-import');
    expect(ack?.payload.orgId).toBe('00D000000000001AAA');
  });

  it('names an org the CLI no longer holds by its alias from the files, never its username', async () => {
    const h = harness({
      'dev@acme.test': found('dev@acme.test', '00D000000000002AAA', 'Developer'),
    });
    const files = [
      onFile('dev@acme.test', 'developer'),
      onFile('gone@acme.test', 'scratch', { alias: 'old-scratch', orgId: '00D000000000009AAA' }),
    ];

    await handlerOf(h, files).handle(importMsg({ usernames: ['dev@acme.test', 'gone@acme.test'] }));

    const warning = h
      .posted()
      .find((m) => m.type === 'notification' && m.payload.level === 'warning');
    expect(String(warning?.payload.message)).toContain(
      'old-scratch (the Salesforce CLI no longer holds this user)',
    );
    expect(String(warning?.payload.message)).not.toContain('gone@acme.test');
  });

  it.each([
    ['a value that is no list', 'dev@acme.test'],
    ['an empty list', []],
    ['a name the CLI would read as a flag', ['--json']],
    ['a name with a space', ['dev @acme.test']],
  ])('refuses %s, and imports nothing', async (_what, usernames) => {
    const h = harness();

    await handlerOf(h, []).handle(importMsg({ usernames }));

    const [reply] = h.posted();
    expect(reply.type).toBe('org:error');
    expect(reply.payload.code).toBe('INVALID_PAYLOAD');
    expect(h.bridge.findOrgs).not.toHaveBeenCalled();
    expect(h.bridge.listOrgs).not.toHaveBeenCalled();
  });
});

describe('an import of several orgs, as the launcher then leads', () => {
  const BY_USER = {
    'dev@acme.test': found('dev@acme.test', '00D000000000002AAA', 'Developer'),
    'scratch@acme.test': found('scratch@acme.test', '00D000000000001AAA', 'Scratch'),
    'uat@client.test': found('uat@client.test', '00D000000000004AAA', 'Sandbox'),
    'admin@client.test': found('admin@client.test', '00D000000000003AAA', 'Production'),
  };
  const FILES = [
    onFile('dev@acme.test', 'developer'),
    onFile('scratch@acme.test', 'scratch'),
    onFile('uat@client.test', 'sandbox'),
    onFile('admin@client.test', 'production'),
  ];

  /** The harness, with the org selected before the import and the selection's callback. */
  function selecting(
    selectedOrgId: string | null,
    byUser: Record<string, SfdxImportResult> = BY_USER,
  ) {
    const h = harness(byUser);
    const onOrgSelected = vi.fn();
    h.deps.onOrgSelected = onOrgSelected;
    h.deps.stateSync = {
      updateState: vi.fn(),
      getState: () => ({ selectedOrgId }),
    } as unknown as HandlerDeps['stateSync'];
    return { h, onOrgSelected };
  }

  it('selects its scratch org when no org is, else its Developer Edition, which the launcher then fills', async () => {
    const { h, onOrgSelected } = selecting(null);
    await handlerOf(h, FILES).handle(
      importMsg({ usernames: ['dev@acme.test', 'scratch@acme.test', 'admin@client.test'] }),
    );
    expect(onOrgSelected).toHaveBeenCalledWith('00D000000000001AAA');
    expect(
      h
        .posted()
        .filter((m) => m.type === 'org:selected')
        .map((m) => m.payload),
    ).toEqual([{ orgId: '00D000000000001AAA' }]);

    const second = selecting(null);
    await handlerOf(second.h, FILES).handle(
      importMsg({ usernames: ['uat@client.test', 'dev@acme.test'] }),
    );
    expect(second.onOrgSelected).toHaveBeenCalledWith('00D000000000002AAA');
  });

  it('selects nothing over an org already selected, nor among sandboxes and production orgs alone', async () => {
    const chosen = selecting('org-chosen');
    chosen.h.orgManager.addOrg({ ...BY_USER['uat@client.test'].org, id: 'org-chosen' });
    await handlerOf(chosen.h, FILES).handle(
      importMsg({ usernames: ['dev@acme.test', 'scratch@acme.test'] }),
    );
    expect(chosen.onOrgSelected).not.toHaveBeenCalled();
    // The list the import sends says which org stays chosen.
    expect(
      chosen.h.posted().find((m) => m.type === 'org:list:response')?.payload.selectedOrgId,
    ).toBe('org-chosen');

    const none = selecting(null);
    await handlerOf(none.h, FILES).handle(
      importMsg({ usernames: ['uat@client.test', 'admin@client.test'] }),
    );
    expect(none.onOrgSelected).not.toHaveBeenCalled();
    expect(none.h.posted().some((m) => m.type === 'org:selected')).toBe(false);
  });

  it('selects one to fill in place of an org chosen that was removed since', async () => {
    const { h, onOrgSelected } = selecting('org-removed');
    await handlerOf(h, FILES).handle(
      importMsg({ usernames: ['dev@acme.test', 'scratch@acme.test'] }),
    );
    expect(onOrgSelected).toHaveBeenCalledWith('00D000000000001AAA');
  });

  it('never selects a Dev Hub, which holds your own work, and saves it marked as one', async () => {
    const hub = found('hub@acme.test', '00D000000000005AAA', 'Developer');
    const files = [...FILES, onFile('hub@acme.test', 'developer', { devHub: true })];
    const withHub = () => selecting(null, { ...BY_USER, [hub.org.username]: hub });

    const hubAndSandbox = withHub();
    await handlerOf(hubAndSandbox.h, files).handle(
      importMsg({ usernames: ['hub@acme.test', 'uat@client.test'] }),
    );
    expect(hubAndSandbox.onOrgSelected).not.toHaveBeenCalled();
    expect(hubAndSandbox.h.posted().some((m) => m.type === 'org:selected')).toBe(false);
    expect(hubAndSandbox.h.orgManager.getOrg(hub.org.id)?.devHub).toBe(true);
    expect(hubAndSandbox.h.orgManager.getOrg('00D000000000004AAA')?.devHub).toBeUndefined();

    const hubAndDev = withHub();
    await handlerOf(hubAndDev.h, files).handle(
      importMsg({ usernames: ['hub@acme.test', 'dev@acme.test'] }),
    );
    expect(hubAndDev.onOrgSelected).toHaveBeenCalledWith('00D000000000002AAA');
  });
});

describe("the launcher's import of one org of the CLI", () => {
  it('imports that org alone, tells the panels, and gives back the org as saved', async () => {
    const h = harness({
      'scratch@acme.test': found('scratch@acme.test', '00D000000000001AAA', 'Scratch'),
      'other@acme.test': found('other@acme.test', '00D000000000002AAA', 'Scratch'),
    });

    const outcome = await handlerOf(h, []).importCliOrg('scratch@acme.test');

    expect(outcome).toEqual({ org: expect.objectContaining({ orgId: '00D000000000001AAA' }) });
    expect(h.bridge.findOrgs).toHaveBeenCalledWith(['scratch@acme.test'], expect.any(Function));
    expect(h.bridge.listOrgs).not.toHaveBeenCalled();
    expect(h.orgManager.getAllOrgs().map((org) => org.username)).toEqual(['scratch@acme.test']);
    expect(h.deps.stateSync.updateState).toHaveBeenCalledWith({
      orgs: [expect.objectContaining({ username: 'scratch@acme.test' })],
    });
  });

  it('says why when the CLI cannot give the org, named by its alias from the files, and saves nothing', async () => {
    const h = harness();
    const files = [onFile('gone@acme.test', 'scratch', { alias: 'old-scratch' })];

    const outcome = await handlerOf(h, files).importCliOrg('gone@acme.test');

    expect(outcome).toEqual({
      error: expect.stringContaining('old-scratch (the Salesforce CLI no longer holds this user)'),
      // For the launcher to say it in its language.
      leftOut: [
        {
          org: 'old-scratch',
          reason: { text: 'the Salesforce CLI no longer holds this user' },
          next: 'logIn',
        },
      ],
    });
    expect(h.orgManager.getAllOrgs()).toEqual([]);
  });

  it('gives up on a CLI that does not give the org within two minutes, and saves nothing even when it does later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = harness();
    let finish: (results: SfdxImportResult[]) => void = () => undefined;
    h.bridge.findOrgs.mockImplementation(
      () =>
        new Promise<SfdxImportResult[]>((resolve) => {
          finish = resolve;
        }),
    );

    const importing = handlerOf(h, []).importCliOrg('slow@acme.test');
    await vi.waitFor(() => expect(h.bridge.findOrgs).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(120_000);
    const outcome = await importing;
    finish([found('slow@acme.test', '00D000000000001AAA', 'Scratch')]);
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome).toEqual({
      error: expect.stringContaining('within 120 s; nothing was imported'),
      failure: { code: 'importTimedOut', params: { seconds: 120 } },
    });
    expect(h.orgManager.getAllOrgs()).toEqual([]);
  });

  it('says the CLI is missing, and calls nothing else', async () => {
    const h = harness();
    h.bridge.isCliAvailable.mockResolvedValue(false);

    const outcome = await handlerOf(h, []).importCliOrg('scratch@acme.test');

    expect(outcome).toEqual({
      error: expect.stringContaining('Salesforce CLI'),
      failure: { code: 'cliMissing' },
    });
    expect(h.bridge.findOrgs).not.toHaveBeenCalled();
  });

  it('refuses what is no username before the CLI runs', async () => {
    const h = harness();

    const outcome = await handlerOf(h, []).importCliOrg('--target-org');

    expect(outcome).toEqual({ error: expect.stringContaining('Not a username') });
    expect(h.bridge.isCliAvailable).not.toHaveBeenCalled();
  });
});
