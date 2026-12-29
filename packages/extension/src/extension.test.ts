import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

const mockOutputChannel = {
  appendLine: vi.fn(),
  dispose: vi.fn(),
};

const mockStatusBarItem = {
  text: '',
  tooltip: '',
  command: '',
  show: vi.fn(),
  hide: vi.fn(),
  dispose: vi.fn(),
};

const mockDisposable = { dispose: vi.fn() };

const mockSecrets = {
  get: vi.fn().mockResolvedValue(undefined),
  store: vi.fn().mockResolvedValue(undefined),
  delete: vi.fn().mockResolvedValue(undefined),
};

const mockWebviewPanel = {
  webview: {
    html: '',
    cspSource: 'https://test.csp.source',
    onDidReceiveMessage: vi.fn().mockReturnValue({ dispose: vi.fn() }),
    postMessage: vi.fn(),
    asWebviewUri: vi.fn().mockImplementation((uri: { toString: () => string }) => ({
      toString: () => `vscode-webview://test/${String(uri)}`,
    })),
  },
  reveal: vi.fn(),
  dispose: vi.fn(),
  onDidDispose: vi.fn(),
};

const mockTreeView = {
  dispose: vi.fn(),
};

const mockEventEmitter = {
  event: vi.fn(),
  fire: vi.fn(),
  dispose: vi.fn(),
};

const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();

/** `vscode.l10n.t` as the host provides it: substitutes `{0}`, or `{name}` from one record of them, returns the source string. */
const substituteL10n = (message: string, ...args: unknown[]): string => {
  const [first] = args;
  if (typeof first === 'object' && first !== null) {
    return message.replace(/\{(\w+)\}/g, (match: string, name: string) =>
      String((first as Record<string, unknown>)[name] ?? match),
    );
  }
  return message.replace(/\{(\d+)\}/g, (_match: string, i: string) => String(args[Number(i)]));
};
const mockL10nT = vi.fn(substituteL10n);

/** The options every MessageBroker was built with, in construction order. */
const brokerOptions: Array<MessageBrokerOptions | undefined> = [];

/**
 * Every process the extension starts and every call it sends a Salesforce org,
 * counted: what an activation costs is asserted below, not guessed. A process
 * fails at once, the way a CLI the host cannot run does; an org refuses the
 * token, the way an expired session does, which sends the extension to the CLI.
 */
const activationCost = { processes: [] as string[], identityCalls: [] as string[] };

/*
 * The home folder a test gives. HOME alone does not reach `homedir()` in a
 * worker thread, where the mutation run plays these tests: the environment is
 * a copy there, and the files of the CLI were read from the real home folder.
 */
const given = vi.hoisted(() => ({ home: undefined as string | undefined }));
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  const homedir = (): string => given.home ?? os.homedir();
  return { ...os, homedir, default: { ...os, homedir } };
});

vi.mock('child_process', () => {
  const start =
    (kind: string) =>
    (...args: unknown[]): { pid: undefined; kill: () => void } => {
      const argv = Array.isArray(args[1]) ? (args[1] as string[]) : [];
      activationCost.processes.push([kind, String(args[0]), ...argv].join(' '));
      const callback = args.at(-1);
      if (typeof callback === 'function') {
        queueMicrotask(() => (callback as (err: Error) => void)(new Error('not run in tests')));
      }
      return { pid: undefined, kill: () => undefined };
    };
  return { exec: start('exec'), execFile: start('execFile'), spawn: start('spawn') };
});

vi.mock('./core/connection/jsforceEntry.js', () => ({
  // The transport a direct connection is given: none of its requests run here.
  HttpProxyTransport: class {},
  jsforce: {
    Connection: class {
      constructor(private readonly options: { instanceUrl: string }) {}
      identity(): Promise<never> {
        activationCost.identityCalls.push(this.options.instanceUrl);
        return Promise.reject(
          Object.assign(new Error('INVALID_SESSION_ID: Session expired or invalid'), {
            errorCode: 'INVALID_SESSION_ID',
          }),
        );
      }
    },
  },
}));

vi.mock('./bridge/MessageBroker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./bridge/MessageBroker')>();
  class OptionsCapturingBroker extends actual.MessageBroker {
    constructor(options?: MessageBrokerOptions) {
      super(options);
      brokerOptions.push(options);
    }
  }
  return { ...actual, MessageBroker: OptionsCapturingBroker };
});

vi.mock('vscode', () => ({
  window: {
    createOutputChannel: vi.fn(() => mockOutputChannel),
    registerWebviewViewProvider: vi.fn(() => mockDisposable),
    registerUriHandler: vi.fn(() => mockDisposable),
    createStatusBarItem: vi.fn(() => ({ ...mockStatusBarItem })),
    createWebviewPanel: vi.fn(() => ({
      ...mockWebviewPanel,
      onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
      onDidChangeViewState: vi.fn(() => ({ dispose: vi.fn() })),
    })),
    createTreeView: vi.fn(() => ({ ...mockTreeView })),
    registerTreeDataProvider: vi.fn(() => mockDisposable),
    showInformationMessage: vi.fn().mockResolvedValue(undefined),
    showErrorMessage: vi.fn().mockResolvedValue(undefined),
    showWarningMessage: vi.fn().mockResolvedValue(undefined),
    showQuickPick: vi.fn().mockResolvedValue(undefined),
  },
  commands: {
    registerCommand: vi.fn((command: string, callback: (...args: unknown[]) => unknown) => {
      registeredCommands.set(command, callback);
      return { dispose: vi.fn() };
    }),
    executeCommand: vi.fn(),
  },
  env: {
    isTelemetryEnabled: false,
    openExternal: vi.fn().mockResolvedValue(true),
  },
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: vi.fn((_key: string, fallback: unknown) => fallback),
    })),
    onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
    workspaceFolders: undefined,
  },
  Uri: {
    parse: vi.fn((value: string) => ({ toString: () => value })),
    joinPath: vi
      .fn()
      .mockImplementation(
        (base: { toString: () => string; fsPath?: string }, ...segments: string[]) => ({
          toString: () => `${base.toString()}/${segments.join('/')}`,
          fsPath: base.fsPath === undefined ? undefined : [base.fsPath, ...segments].join('/'),
        }),
      ),
  },
  l10n: {
    // Indirection on purpose: the factory runs while the module body is still
    // in its temporal dead zone, so the spy is read at call time, not here.
    t: (message: string, ...args: unknown[]) => mockL10nT(message, ...args),
  },
  EventEmitter: vi.fn(() => mockEventEmitter),
  ThemeIcon: vi.fn().mockImplementation((iconId: string) => ({ id: iconId })),
  ThemeColor: vi.fn().mockImplementation((colorId: string) => ({ id: colorId })),
  TreeItem: vi.fn().mockImplementation((label: string, collapsibleState: number) => ({
    label,
    collapsibleState,
  })),
}));

import { activate, deactivate, buildStatusBarLabel, localizedFixSuggestion } from './extension';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrgManager } from './core/connection/OrgManager';
import { OrgRegistry } from './core/connection/OrgRegistry';
import { WebviewStateSync } from './bridge/WebviewStateSync';
import { BackgroundOperationRegistry } from './core/engine/BackgroundOperationRegistry';
import { packCatalogue } from './core/i18n/packedCatalogue';
import { MODULE_COMMANDS } from './composition/moduleCommands';
import { noteRunBegun } from './modules/audit/auditTrail';
import { noteOrgsUnder, noteRunsAs, runsNotedIn } from './modules/forge/storageWritten';
import type { SidebarViewProvider } from './providers/SidebarViewProvider';
import { ExtensionHandlers } from './bridge/ExtensionHandlers';
import type { StatusBarOrg } from './extension';
import type { BaseMessage } from '@sandforge/shared';
import { MessageBroker, type MessageBrokerOptions } from './bridge/MessageBroker';
import type { RealtimeHandler } from './bridge/handlers/RealtimeHandler';
import { inboundRequest } from './test/mockFactories';
import { namedProxyFor, readEditorProxyBy } from './core/connection/proxyFor.js';

function createMockMemento(): import('vscode').Memento {
  const store = new Map<string, unknown>();
  return {
    keys: () => [...store.keys()],
    get: <T>(key: string, defaultValue?: T): T => {
      if (store.has(key)) {
        return store.get(key) as T;
      }
      return defaultValue as T;
    },
    update: (key: string, value: unknown) => {
      store.set(key, value);
      return Promise.resolve();
    },
  };
}

/** @param workspaceState - What an earlier window left for this workspace; nothing by default. */
function createContext(workspaceState = createMockMemento()): import('vscode').ExtensionContext {
  return {
    extensionUri: { fsPath: '/test', toString: () => 'file:///test' },
    globalStorageUri: { fsPath: '/test/global', toString: () => 'file:///test/global' },
    extension: { id: 'sandforge.sandforge', packageJSON: { version: '1.2.5' } },
    subscriptions: [] as unknown[],
    secrets: mockSecrets,
    globalState: createMockMemento(),
    workspaceState,
  } as unknown as import('vscode').ExtensionContext;
}

describe('extension', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    registeredCommands.clear();
    await deactivate();
  });

  it('should activate and create output channel', () => {
    const context = createContext();

    activate(context);

    expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
      expect.stringContaining('SandForge is now active.'),
    );
  });

  it('notes the runs of its window as the extension’s, once started', () => {
    const orgId = '00D000000000009AAA';
    noteRunsAs('terminal');
    try {
      activate(createContext());
      noteRunBegun({ action: 'forge_execute', orgId, operationId: 'forge-of-a-window' }, 1);

      expect(runsNotedIn(orgId).map(({ side }) => side)).toEqual(['extension']);
    } finally {
      noteRunsAs('terminal');
    }
  });

  it('notes a run on a sandbox refreshed since it was registered under the id a terminal reads of it', () => {
    const registered = '00D000000000011AAA';
    const refreshed = '00D000000000012AAA';
    const sandbox = {
      id: registered,
      orgId: registered,
      alias: 'UAT',
      username: 'admin@example.com.uat',
      instanceUrl: 'https://example--uat.sandbox.my.salesforce.com',
      orgType: 'Sandbox',
    } as unknown as ReturnType<OrgManager['getOrg']>;
    const spies = [
      vi
        .spyOn(OrgManager.prototype, 'getOrg')
        .mockImplementation((id) => (id === registered ? sandbox : undefined)),
      vi.spyOn(ExtensionHandlers.prototype, 'registerAll'),
    ] as const;
    try {
      activate(createContext());
      const handlers = spies[1].mock.contexts[0] as ExtensionHandlers;
      handlers.sandboxRefreshes.observe(registered, { organizationId: refreshed }, 'connection');
      noteRunBegun(
        { action: 'backup_restore', orgId: registered, operationId: 'restore-of-a-window' },
        0,
      );

      expect(runsNotedIn(refreshed).map(({ id }) => id)).toEqual(['restore-of-a-window']);
    } finally {
      for (const spy of spies) spy.mockRestore();
      noteOrgsUnder(() => undefined);
      noteRunsAs('terminal');
    }
  });

  it('says in its log, where someone reads it, that a run named by no Organization Id is not noted', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      activate(createContext());
      noteRunBegun(
        { action: 'backup_restore', orgId: 'acme-uat', operationId: 'restore-by-alias' },
        0,
      );

      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringMatching(/\[WARN\] "acme-uat" is not an Organization Id/),
      );
      expect(stderr).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      noteOrgsUnder(() => undefined);
      noteRunsAs('terminal');
    }
  });

  it('should register sidebar webview view provider', async () => {
    const context = createContext();

    activate(context);

    const vscode = await import('vscode');
    expect(vscode.window.registerWebviewViewProvider).toHaveBeenCalledWith(
      'sandforge.sidebarView',
      expect.objectContaining({}),
    );
  });

  it('should register module commands', async () => {
    const context = createContext();

    activate(context);

    const vscode = await import('vscode');
    // Every module route known to the sidebar has a registered command —
    // the list is derived from the single source of truth so it cannot drift.
    for (const { command } of MODULE_COMMANDS) {
      expect(vscode.commands.registerCommand).toHaveBeenCalledWith(command, expect.any(Function));
    }
  });

  it('should set up status bar with org count, opening Organizations while no org is registered', async () => {
    const context = createContext();

    activate(context);

    const vscode = await import('vscode');
    // createStatusBarItem is called by StatusBarProvider
    expect(vscode.window.createStatusBarItem).toHaveBeenCalled();
    // Verify the created item gets proper text/command
    const calls = vi.mocked(vscode.window.createStatusBarItem).mock.results;
    const statusBarItem = calls[0]?.value as typeof mockStatusBarItem;
    expect(statusBarItem.text).toBe('$(flame) SandForge: 0 orgs');
    expect(statusBarItem.command).toBe('sandforge.openOrgs');
  });

  it('sets up the status bar in the editor’s language, with its plural', async () => {
    const vscode = await import('vscode');
    (vscode.env as { language?: string }).language = 'fr';
    speaking('fr');
    try {
      activate(createContext());

      const calls = vi.mocked(vscode.window.createStatusBarItem).mock.results;
      const statusBarItem = calls[0]?.value as typeof mockStatusBarItem;
      expect(statusBarItem.text).toBe('$(flame) SandForge : 0 org');
      expect(statusBarItem.tooltip).toBe(
        'SandForge — Cliquez pour connecter une org depuis la page Organisations',
      );
    } finally {
      mockL10nT.mockImplementation(substituteL10n);
      (vscode.env as { language?: string }).language = undefined;
    }
  });

  it('should refresh the status bar when the sidebar selects an org', async () => {
    const context = createContext();
    activate(context);

    const vscode = await import('vscode');
    const provider = vi.mocked(vscode.window.registerWebviewViewProvider).mock
      .calls[0][1] as unknown as SidebarViewProvider;

    // Resolve the sidebar view and capture its message handler.
    let messageHandler: ((message: Record<string, unknown>) => void) | undefined;
    const mockView = {
      webview: {
        options: undefined,
        html: '',
        cspSource: 'https://test.csp.source',
        onDidReceiveMessage: vi.fn((handler: (message: Record<string, unknown>) => void) => {
          messageHandler = handler;
          return { dispose: vi.fn() };
        }),
        postMessage: vi.fn(),
        asWebviewUri: vi.fn((uri: { toString: () => string }) => ({
          toString: () => String(uri),
        })),
      },
      onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
      onDidChangeVisibility: vi.fn(() => ({ dispose: vi.fn() })),
    };
    provider.resolveWebviewView(mockView as never, undefined, undefined);

    const calls = vi.mocked(vscode.window.createStatusBarItem).mock.results;
    const statusBarItem = calls[0]?.value as typeof mockStatusBarItem;
    const showCallsBefore = statusBarItem.show.mock.calls.length;

    messageHandler?.({ type: 'sidebar:selectOrg', payload: { orgId: 'org-x' } });

    // The selection triggers a status bar refresh (setItem -> show again).
    expect(statusBarItem.show.mock.calls.length).toBe(showCallsBefore + 1);
  });

  it('sends the selected org with the org list it pushes to the sidebar when the orgs change, and none once no org is left', async () => {
    let orgListener: (() => void) | undefined;
    const getAllOrgs = vi
      .spyOn(OrgManager.prototype, 'getAllOrgs')
      .mockReturnValue([
        { id: 'org-x', alias: 'x', username: 'admin@x.test', status: 'connected' },
      ] as unknown as ReturnType<OrgManager['getAllOrgs']>);
    const onOrgChange = vi
      .spyOn(OrgManager.prototype, 'onOrgChange')
      .mockImplementation((listener) => {
        orgListener = listener as () => void;
        return () => undefined;
      });
    try {
      activate(createContext());

      const vscode = await import('vscode');
      const provider = vi.mocked(vscode.window.registerWebviewViewProvider).mock
        .calls[0][1] as unknown as SidebarViewProvider;
      let messageHandler: ((message: Record<string, unknown>) => void) | undefined;
      const postMessage = vi.fn();
      const mockView = {
        webview: {
          options: undefined,
          html: '',
          cspSource: 'https://test.csp.source',
          onDidReceiveMessage: vi.fn((handler: (message: Record<string, unknown>) => void) => {
            messageHandler = handler;
            return { dispose: vi.fn() };
          }),
          postMessage,
          asWebviewUri: vi.fn((uri: { toString: () => string }) => ({
            toString: () => String(uri),
          })),
        },
        onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
        onDidChangeVisibility: vi.fn(() => ({ dispose: vi.fn() })),
      };
      provider.resolveWebviewView(mockView as never, undefined, undefined);

      messageHandler?.({ type: 'sidebar:selectOrg', payload: { orgId: 'org-x' } });
      postMessage.mockClear();
      orgListener?.();

      expect(postMessage).toHaveBeenCalledWith({
        type: 'org:list:response',
        payload: expect.objectContaining({ selectedOrgId: 'org-x' }),
      });

      // The last org removed, the next one registered is a first one again.
      const told = vi.spyOn(WebviewStateSync.prototype, 'updateState');
      getAllOrgs.mockReturnValue([]);
      orgListener?.();
      expect(postMessage).toHaveBeenLastCalledWith({
        type: 'org:list:response',
        payload: { orgs: [], selectedOrgId: undefined },
      });
      expect(told).toHaveBeenLastCalledWith({ orgs: [], selectedOrgId: null });
      told.mockRestore();
    } finally {
      getAllOrgs.mockRestore();
      onOrgChange.mockRestore();
    }
  });

  describe('the org chosen, once the window is reloaded', () => {
    const orgs = [
      { id: 'org-first', alias: 'first', username: 'admin@first.test', status: 'connected' },
      { id: 'org-chosen', alias: 'chosen', username: 'admin@chosen.test', status: 'connected' },
    ] as unknown as ReturnType<OrgManager['getAllOrgs']>;
    const spies: MockInstance[] = [];

    beforeEach(() => {
      spies.push(
        vi.spyOn(OrgManager.prototype, 'getAllOrgs').mockImplementation(() => orgs),
        vi
          .spyOn(OrgManager.prototype, 'getOrg')
          .mockImplementation((id) => orgs.find((org) => org.id === id)),
      );
    });

    afterEach(() => {
      for (const spy of spies.splice(0)) spy.mockRestore();
      vi.unstubAllEnvs();
    });

    /** One window: activated on what the workspace kept, its side panel resolved. */
    async function openWindow(workspaceState: import('vscode').Memento) {
      vi.clearAllMocks();
      const selected = vi.spyOn(WebviewStateSync.prototype, 'updateState');
      spies.push(selected);
      activate(createContext(workspaceState));
      const vscode = await import('vscode');
      const provider = vi.mocked(vscode.window.registerWebviewViewProvider).mock
        .calls[0][1] as unknown as SidebarViewProvider;
      let send: ((message: Record<string, unknown>) => void) | undefined;
      const disposable = () => ({ dispose: vi.fn() });
      provider.resolveWebviewView(
        {
          webview: {
            options: undefined,
            html: '',
            cspSource: 'https://test.csp.source',
            onDidReceiveMessage: (handler: (message: Record<string, unknown>) => void) => {
              send = handler;
              return disposable();
            },
            postMessage: vi.fn(),
            asWebviewUri: (uri: { toString: () => string }) => ({ toString: () => String(uri) }),
          },
          onDidDispose: disposable,
          onDidChangeVisibility: disposable,
        } as never,
        undefined,
        undefined,
      );
      const item = vi.mocked(vscode.window.createStatusBarItem).mock.results[0]
        ?.value as typeof mockStatusBarItem;
      return {
        send: (type: string, payload: Record<string, unknown>) => send?.({ type, payload }),
        statusBar: () => item.text,
        /** The org the pages are told is chosen, by the last word on it. */
        chosen: () =>
          selected.mock.calls
            .map(([state]) => state)
            .filter((state) => 'selectedOrgId' in state)
            .at(-1)?.selectedOrgId,
      };
    }

    it('is the one the pages open on and the status bar names', async () => {
      const workspace = createMockMemento();
      const before = await openWindow(workspace);
      expect(before.statusBar()).toContain('first');
      before.send('sidebar:selectOrg', { orgId: 'org-chosen' });
      await deactivate();

      const after = await openWindow(workspace);
      expect(after.statusBar()).toContain('chosen');
      expect(after.chosen()).toBe('org-chosen');
    });

    it('comes before the org the Salesforce CLI targets by default, which is followed and not kept', async () => {
      vi.stubEnv('SF_TARGET_ORG', 'first');
      const workspace = createMockMemento();
      const never = await openWindow(workspace);
      await vi.waitFor(() => expect(never.chosen()).toBe('org-first'));
      await deactivate();

      vi.stubEnv('SF_TARGET_ORG', 'chosen');
      const retargeted = await openWindow(workspace);
      await vi.waitFor(() => expect(retargeted.chosen()).toBe('org-chosen'));
      retargeted.send('sidebar:selectOrg', { orgId: 'org-first' });
      await deactivate();

      const after = await openWindow(workspace);
      // Past the read of the CLI's files, which would have answered by now.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(after.chosen()).toBe('org-first');
      expect(after.statusBar()).toContain('first');
    });
  });

  it('answers the sidebar’s line under Checkpoints, and tells it again when this window’s checkpoints change', async () => {
    let changed: (() => void) | undefined;
    const onCheckpointsChanged = vi
      .spyOn(ExtensionHandlers.prototype, 'onCheckpointsChanged')
      .mockImplementation((listener) => {
        changed = listener;
        return () => undefined;
      });
    try {
      activate(createContext());

      const vscode = await import('vscode');
      const provider = vi.mocked(vscode.window.registerWebviewViewProvider).mock
        .calls[0][1] as unknown as SidebarViewProvider;
      let messageHandler: ((message: Record<string, unknown>) => void) | undefined;
      const postMessage = vi.fn();
      const mockView = {
        webview: {
          options: undefined,
          html: '',
          cspSource: 'https://test.csp.source',
          onDidReceiveMessage: vi.fn((handler: (message: Record<string, unknown>) => void) => {
            messageHandler = handler;
            return { dispose: vi.fn() };
          }),
          postMessage,
          asWebviewUri: vi.fn((uri: { toString: () => string }) => ({
            toString: () => String(uri),
          })),
        },
        onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
        onDidChangeVisibility: vi.fn(() => ({ dispose: vi.fn() })),
      };
      provider.resolveWebviewView(mockView as never, undefined, undefined);
      const lines = () =>
        postMessage.mock.calls
          .map(([message]) => message as { type: string; payload: unknown })
          .filter((message) => message.type === 'sidebar:lastCheckpoint');

      // An org SandForge does not know has no line: answered without reading the store.
      messageHandler?.({ type: 'sidebar:requestLastCheckpoint', payload: { orgId: 'org-x' } });
      await vi.waitFor(() => expect(lines()).toHaveLength(1));
      expect(lines()[0].payload).toEqual({ orgId: 'org-x' });

      changed?.();
      await vi.waitFor(() => expect(lines()).toHaveLength(2));
      expect(lines()[1].payload).toEqual({ orgId: 'org-x' });
    } finally {
      onCheckpointsChanged.mockRestore();
    }
  });

  it('should register the openOrgInBrowser command (and no native orgs tree)', async () => {
    const context = createContext();

    activate(context);

    const vscode = await import('vscode');
    // The native Organizations tree is gone — the launcher dropdown is the
    // only org surface; the browser-open command stays for it.
    expect(vscode.commands.registerCommand).toHaveBeenCalledWith(
      'sandforge.openOrgInBrowser',
      expect.any(Function),
    );
    expect(vscode.commands.registerCommand).not.toHaveBeenCalledWith(
      'sandforge.orgsView.refresh',
      expect.any(Function),
    );
    expect(vscode.window.registerTreeDataProvider).not.toHaveBeenCalled();
  });

  describe('sandforge.openOrgInBrowser', () => {
    // The command opens a URL read from stored org state, which is
    // hand-editable and filled by sfdx imports. It shares its HTTPS allowlist
    // with monitor:open-apex-jobs, but only the handler's refusal was tested:
    // bypassing the command's check left every test here green.
    const orgWith = (instanceUrl: string) =>
      ({ id: 'org-1', alias: 'Acme', instanceUrl }) as unknown as ReturnType<OrgManager['getOrg']>;
    let getOrg: MockInstance<OrgManager['getOrg']> | undefined;
    let getAllOrgs: MockInstance<OrgManager['getAllOrgs']> | undefined;

    afterEach(() => {
      getOrg?.mockRestore();
      getAllOrgs?.mockRestore();
      getOrg = undefined;
      getAllOrgs = undefined;
    });

    const registered = [
      {
        id: 'org-1',
        alias: 'Acme',
        username: 'admin@acme.test',
        instanceUrl: 'https://acme.my.salesforce.com',
      },
      {
        id: 'org-2',
        alias: 'Globex',
        username: 'admin@globex.test',
        instanceUrl: 'https://globex.my.salesforce.com',
      },
    ] as unknown as ReturnType<OrgManager['getAllOrgs']>;

    function stubRegisteredOrgs(orgs: ReturnType<OrgManager['getAllOrgs']>): void {
      getAllOrgs = vi.spyOn(OrgManager.prototype, 'getAllOrgs').mockReturnValue(orgs);
      getOrg = vi
        .spyOn(OrgManager.prototype, 'getOrg')
        .mockImplementation((id: string) => orgs.find((org) => org.id === id));
    }

    it('asks which org to open when it is run without an org id', async () => {
      stubRegisteredOrgs(registered);
      activate(createContext());
      const vscode = await import('vscode');
      vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(
        (async (items: unknown) => (items as { label: string }[])[1]) as never,
      );

      await registeredCommands.get('sandforge.openOrgInBrowser')?.();

      const items = vi.mocked(vscode.window.showQuickPick).mock.calls[0][0] as {
        label: string;
        description?: string;
      }[];
      expect(items.map((item) => item.label)).toEqual(['Acme', 'Globex']);
      expect(items[1].description).toBe('admin@globex.test');
      expect(vscode.Uri.parse).toHaveBeenCalledWith('https://globex.my.salesforce.com/', true);
      expect(vscode.env.openExternal).toHaveBeenCalledTimes(1);
    });

    it('opens nothing when the org picker is dismissed', async () => {
      stubRegisteredOrgs(registered);
      activate(createContext());
      const vscode = await import('vscode');

      await registeredCommands.get('sandforge.openOrgInBrowser')?.();

      expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(1);
      expect(vscode.env.openExternal).not.toHaveBeenCalled();
    });

    it('says there is no org to open instead of showing an empty picker', async () => {
      stubRegisteredOrgs([] as unknown as ReturnType<OrgManager['getAllOrgs']>);
      activate(createContext());
      const vscode = await import('vscode');

      await registeredCommands.get('sandforge.openOrgInBrowser')?.();

      expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
      expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
      expect(vscode.env.openExternal).not.toHaveBeenCalled();
    });

    it.each([
      'javascript:alert(1)',
      'file:///etc/passwd',
      'http://acme.my.salesforce.com',
      'not a url',
    ])('refuses to open %s', async (instanceUrl) => {
      getOrg = vi.spyOn(OrgManager.prototype, 'getOrg').mockReturnValue(orgWith(instanceUrl));
      activate(createContext());
      const vscode = await import('vscode');

      registeredCommands.get('sandforge.openOrgInBrowser')?.('org-1');

      expect(vscode.env.openExternal).not.toHaveBeenCalled();
      expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
    });

    it('opens the URL that passed the check, parsed strictly', async () => {
      getOrg = vi
        .spyOn(OrgManager.prototype, 'getOrg')
        .mockReturnValue(orgWith('https://acme.my.salesforce.com'));
      activate(createContext());
      const vscode = await import('vscode');

      registeredCommands.get('sandforge.openOrgInBrowser')?.('org-1');

      expect(vscode.Uri.parse).toHaveBeenCalledWith('https://acme.my.salesforce.com/', true);
      expect(vscode.env.openExternal).toHaveBeenCalledTimes(1);
    });
  });

  it('should push disposables to subscriptions', () => {
    const context = createContext();

    activate(context);

    // 18 module commands (Home, Checkpoints and Back into service among them, Grappe's retired) + 1 cheers + 1 sandforge.ai config-change listener
    // + 1 sandforge.forge.graphView config-change listener
    // + outputChannel + sidebarRegistration + sidebarProvider
    // + openOrgInBrowser command + AI token budget reset command
    // + the two Frozen dataset salt commands (copy, use)
    // + statusBar + panelManager + stateSync + backgroundRegistry + orgChange unsub
    // + checkpoints-changed unsub (the sidebar's line under Checkpoints)
    // + orgManager + offlineManager + liveOperationTracker
    // + performanceTracker + sandbox refresh detection + pipeline triggers
    // + the context the walkthrough's Connect step completes on
    // + the context its Fill step completes on, once a seed has succeeded = 42
    // + the handler of the links that open a page
    // + the Reconnect offered on an org that refused its session
    // + the sandboxes marked Staging, kept for the command line
    expect(context.subscriptions.length).toBe(45);
  });

  it('tells the editor at activation that no org is registered yet, which Get Started reads', async () => {
    activate(createContext());
    const vscode = await import('vscode');

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'setContext',
      'sandforge.hasOrg',
      false,
    );
  });

  it('shows the side panel, then opens Home, as a window starts after an update', async () => {
    const context = createContext();
    await context.globalState.update('sandforge.lastVersion', '1.1.0');
    activate(context);
    const vscode = await import('vscode');

    await vi.waitFor(() => {
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('sandforge.openHome');
    });
    const ran = vi.mocked(vscode.commands.executeCommand).mock.calls.map(([command]) => command);
    expect(ran.indexOf('workbench.view.extension.sandforge')).toBeGreaterThanOrEqual(0);
    expect(ran.indexOf('workbench.view.extension.sandforge')).toBeLessThan(
      ran.indexOf('sandforge.openHome'),
    );
    // Home opens through the command activation registered, not around it.
    expect(registeredCommands.has('sandforge.openHome')).toBe(true);
  });

  it('opens nothing as a window starts on the version that ran last', async () => {
    const context = createContext();
    await context.globalState.update('sandforge.lastVersion', '1.2.5');
    activate(context);
    const vscode = await import('vscode');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const ran = vi.mocked(vscode.commands.executeCommand).mock.calls.map(([command]) => command);
    expect(ran).not.toContain('workbench.view.extension.sandforge');
    expect(ran).not.toContain('sandforge.openHome');
  });

  it("opens nothing as a window starts after an update when What's New is turned off", async () => {
    const vscode = await import('vscode');
    vi.mocked(vscode.workspace.getConfiguration).mockImplementation(
      () =>
        ({
          get: vi.fn((key: string, fallback: unknown) =>
            key === 'showWhatsNew' ? false : fallback,
          ),
        }) as unknown as ReturnType<typeof vscode.workspace.getConfiguration>,
    );
    const context = createContext();
    await context.globalState.update('sandforge.lastVersion', '1.1.0');
    try {
      activate(context);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const ran = vi.mocked(vscode.commands.executeCommand).mock.calls.map(([command]) => command);
      expect(ran).not.toContain('workbench.view.extension.sandforge');
      expect(ran).not.toContain('sandforge.openHome');
    } finally {
      vi.mocked(vscode.workspace.getConfiguration).mockImplementation(
        () =>
          ({
            get: vi.fn((_key: string, fallback: unknown) => fallback),
          }) as unknown as ReturnType<typeof vscode.workspace.getConfiguration>,
      );
    }
  });

  it('names the proxy of the settings for a call it refuses, unless the editor goes through none', async () => {
    const vscode = await import('vscode');
    const settings = (proxySupport: string): void => {
      vi.mocked(vscode.workspace.getConfiguration).mockImplementation(
        () =>
          ({
            get: vi.fn(
              (key: string, fallback: unknown) =>
                ({
                  'http.proxy': 'http://proxy.example.test:8080',
                  'http.proxySupport': proxySupport,
                })[key] ?? fallback,
            ),
          }) as unknown as ReturnType<typeof vscode.workspace.getConfiguration>,
      );
    };
    try {
      settings('override');
      activate(createContext());
      expect(namedProxyFor('https://acme.my.salesforce.com', {})).toMatchObject({
        namedBy: 'the "http.proxy" setting of VS Code',
        address: 'http://proxy.example.test:8080',
      });
      settings('off');
      expect(namedProxyFor('https://acme.my.salesforce.com', {})).toBeUndefined();
    } finally {
      readEditorProxyBy(() => undefined);
      vi.mocked(vscode.workspace.getConfiguration).mockImplementation(
        () =>
          ({
            get: vi.fn((_key: string, fallback: unknown) => fallback),
          }) as unknown as ReturnType<typeof vscode.workspace.getConfiguration>,
      );
    }
  });

  it('writes telemetry log records to the output channel as readable lines, not raw JSON', async () => {
    activate(createContext());

    // The secret migration runs at activation and logs its summary through pino.
    await vi.waitFor(() =>
      expect(mockOutputChannel.appendLine).toHaveBeenCalledWith(
        expect.stringMatching(/^\[[\d-]+T[\d:.]+Z\] \[INFO\] secret migration complete \{/),
      ),
    );
    const lines = mockOutputChannel.appendLine.mock.calls.map((call) => String(call[0]));
    expect(lines.some((line) => line.startsWith('{"level"'))).toBe(false);
  });

  it('lets a module panel load resources from the webview bundle only', async () => {
    activate(createContext());
    const vscode = await import('vscode');

    registeredCommands.get('sandforge.openMonitor')?.();

    const options = vi.mocked(vscode.window.createWebviewPanel).mock.calls[0][3] as {
      localResourceRoots: readonly { toString(): string }[];
    };
    expect(options.localResourceRoots.map(String)).toEqual(['file:///test/webview-dist']);
  });

  it('disposes the state sync and the background registry with the extension', () => {
    const stateSyncDispose = vi.spyOn(WebviewStateSync.prototype, 'dispose');
    const registryDispose = vi.spyOn(BackgroundOperationRegistry.prototype, 'dispose');
    try {
      const context = createContext();
      activate(context);

      for (const sub of context.subscriptions as { dispose: () => unknown }[]) {
        sub.dispose();
      }

      expect(stateSyncDispose).toHaveBeenCalledTimes(1);
      expect(registryDispose).toHaveBeenCalledTimes(1);
    } finally {
      stateSyncDispose.mockRestore();
      registryDispose.mockRestore();
    }
  });

  it('should deactivate without error', async () => {
    const context = createContext();
    activate(context);

    await expect(deactivate()).resolves.toBeUndefined();
  });

  it('stops the sign-ins still waiting before anything else, a view still loading its modules included', () => {
    activate(createContext());
    const stop = vi.spyOn(ExtensionHandlers.prototype, 'stopSignIns');
    try {
      // Not awaited: the host may be ended while the modules of a view load.
      void deactivate();
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      stop.mockRestore();
    }
  });

  it('should handle double deactivation without error', async () => {
    await expect(deactivate()).resolves.toBeUndefined();
  });
});

describe('what an activation costs before a SandForge view opens', () => {
  /** Lets every promise chain the activation started run to its end. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

  let spies: MockInstance[] = [];
  /** Org ids unique across the file: the connection pool and circuit breakers outlive a test. */
  let orgSeq = 0;

  beforeEach(async () => {
    // Torn down first: the modules the last test's view wired finish within
    // it, and what they log is cleared with the rest.
    await deactivate();
    vi.clearAllMocks();
    activationCost.processes.length = 0;
    activationCost.identityCalls.length = 0;
    // Hermetic: the CLI's default org is read from this variable before any
    // file, so the machine's own configuration is never read.
    vi.stubEnv('SF_TARGET_ORG', 'nobody@example.invalid');
  });

  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    spies = [];
    vi.unstubAllEnvs();
  });

  /** Registers `count` orgs, each with a token every org will refuse. */
  function registerOrgs(count: number): void {
    const orgs = Array.from({ length: count }, (_, index) => ({
      id: `org-${++orgSeq}`,
      alias: `org${index}`,
      username: `admin${index}@example.com`,
      instanceUrl: `https://org${index}.my.salesforce.com`,
      orgType: 'Sandbox',
      status: 'connected',
      metadata: { apiVersion: '62.0', edition: 'Developer Edition' },
    })) as unknown as ReturnType<OrgManager['getAllOrgs']>;
    spies.push(
      vi.spyOn(OrgManager.prototype, 'getAllOrgs').mockReturnValue(orgs),
      vi
        .spyOn(OrgManager.prototype, 'getOrg')
        .mockImplementation((id: string) => orgs.find((org) => org.id === id)),
      vi.spyOn(OrgRegistry.prototype, 'getCredentials').mockImplementation(async (id: string) => ({
        loginUrl: 'https://login.salesforce.com',
        accessToken: `token-${id}`,
        instanceUrl: orgs.find((org) => org.id === id)?.instanceUrl,
      })),
    );
  }

  async function openSidebar(): Promise<void> {
    const vscode = await import('vscode');
    const provider = vi.mocked(vscode.window.registerWebviewViewProvider).mock
      .calls[0][1] as unknown as SidebarViewProvider;
    provider.resolveWebviewView(
      {
        webview: {
          options: undefined,
          html: '',
          cspSource: 'https://test.csp.source',
          onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
          postMessage: vi.fn(),
          asWebviewUri: vi.fn((uri: { toString: () => string }) => ({
            toString: () => String(uri),
          })),
        },
        onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
        onDidChangeVisibility: vi.fn(() => ({ dispose: vi.fn() })),
      } as never,
      undefined,
      undefined,
    );
  }

  const logged = (): string[] => mockOutputChannel.appendLine.mock.calls.map((c) => String(c[0]));

  it('starts no process and calls no org when no org is registered', async () => {
    activate(createContext());
    await settle();

    expect(activationCost.processes).toEqual([]);
    expect(activationCost.identityCalls).toEqual([]);
  });

  it('starts no process and calls no org with three orgs registered, until a view opens', async () => {
    registerOrgs(3);
    activate(createContext());
    await settle();

    expect(activationCost.processes).toEqual([]);
    expect(activationCost.identityCalls).toEqual([]);
    expect(logged().some((line) => line.includes('Validating 3 registered org(s)'))).toBe(false);

    await openSidebar();
    await vi.waitFor(() => expect(activationCost.identityCalls).toHaveLength(3));
    await settle();

    // Each refused token is still taken to the CLI, as before; only when has
    // moved. Every process is one of those refreshes: the default org is read
    // from the CLI's files, not by running it.
    expect(activationCost.identityCalls).toEqual([
      'https://org0.my.salesforce.com',
      'https://org1.my.salesforce.com',
      'https://org2.my.salesforce.com',
    ]);
    const refreshed = new Set(
      activationCost.processes.map((line) => /admin(\d)@example\.com/.exec(line)?.[1]),
    );
    expect(refreshed).toEqual(new Set(['0', '1', '2']));
  });

  it('checks the orgs once per window, however many views open after the first', async () => {
    registerOrgs(2);
    activate(createContext());
    await openSidebar();
    await vi.waitFor(() => expect(activationCost.identityCalls).toHaveLength(2));

    registeredCommands.get('sandforge.openMonitor')?.();
    registeredCommands.get('sandforge.openSeed')?.();
    await openSidebar();
    await settle();

    expect(activationCost.identityCalls).toHaveLength(2);
  });

  it('opens by a link the panels its commands open, and asks the orgs nothing more, whatever the link adds', async () => {
    const vscode = await import('vscode');
    const run = vi.mocked(vscode.commands.executeCommand);
    run.mockImplementation((command: string, ...args: unknown[]) =>
      Promise.resolve(registeredCommands.get(command)?.(...args)),
    );
    /** The panels opened, and what they cost the orgs, once `openAll` opened every page. */
    const opened = async (openAll: () => void) => {
      await deactivate();
      registeredCommands.clear();
      vi.mocked(vscode.window.createWebviewPanel).mockClear();
      vi.mocked(vscode.window.registerUriHandler).mockClear();
      activationCost.processes.length = 0;
      activationCost.identityCalls.length = 0;
      registerOrgs(2);
      activate(createContext());
      openAll();
      await vi.waitFor(() => expect(activationCost.identityCalls).toHaveLength(2));
      await settle();
      return {
        panels: vi.mocked(vscode.window.createWebviewPanel).mock.calls.map(([type]) => type),
        logins: activationCost.processes.filter((line) => /\blogin\b/.test(line)),
        calls: activationCost.processes.length,
      };
    };
    try {
      const byCommand = await opened(() => {
        for (const { command } of MODULE_COMMANDS) registeredCommands.get(command)?.();
      });
      const byLink = await opened(() => {
        const [[handler]] = vi.mocked(vscode.window.registerUriHandler).mock.calls;
        for (const { moduleId } of MODULE_COMMANDS) {
          const query = 'orgAction=login-web&reconnectOrgId=org-1&seedMode=fill&run=1';
          void handler.handleUri({ path: `/${moduleId}`, query } as import('vscode').Uri);
        }
      });

      expect(byLink.panels).toEqual(MODULE_COMMANDS.map(({ moduleId }) => `sandforge.${moduleId}`));
      expect(byLink).toEqual(byCommand);
      expect(byLink.logins).toEqual([]);
    } finally {
      run.mockReset();
    }
  });

  it('marks with the first view, from the files of the CLI, an org registered before that is a Dev Hub', async () => {
    const home = mkdtempSync(join(tmpdir(), 'sandforge-hub-'));
    try {
      mkdirSync(join(home, '.sfdx'));
      writeFileSync(
        join(home, '.sfdx', 'admin0@example.com.json'),
        JSON.stringify({ orgId: 'org-on-file', username: 'admin0@example.com', isDevHub: true }),
      );
      given.home = home;
      const updated = vi.spyOn(OrgRegistry.prototype, 'updateOrgMetadata');
      spies.push(updated);
      registerOrgs(2);
      activate(createContext());
      await settle();
      expect(updated).not.toHaveBeenCalled();

      await openSidebar();
      await vi.waitFor(() =>
        expect(updated.mock.calls.map(([org]) => [org.username, org.devHub])).toEqual([
          ['admin0@example.com', true],
        ]),
      );
    } finally {
      given.home = undefined;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('finishes wiring the modules a view started before deactivation returns', async () => {
    activate(createContext());
    registeredCommands.get('sandforge.openMonitor')?.();
    await deactivate();
    vi.clearAllMocks();
    await settle();

    expect(
      logged().filter((line) =>
        /Forge v2 module initialized|Autopilot module initialized|Rule-based analysis modules initialized/.test(
          line,
        ),
      ),
    ).toEqual([]);
  });

  it('wires Forge, Autopilot and the analysis modules with the first view, not at activation', async () => {
    activate(createContext());
    await settle();
    const wired = (): string[] =>
      logged().filter((line) =>
        /Forge v2 module initialized|Autopilot module initialized|Rule-based analysis modules initialized/.test(
          line,
        ),
      );
    expect(wired()).toEqual([]);

    registeredCommands.get('sandforge.openMonitor')?.();
    await vi.waitFor(() => expect(wired()).toHaveLength(3));
  });
});

describe('buildStatusBarLabel', () => {
  const connectedOrg: StatusBarOrg = {
    id: 'o1',
    alias: 'dev',
    username: 'admin@dev.com',
    status: 'connected',
  };
  const expiredOrg: StatusBarOrg = {
    id: 'o2',
    alias: 'prod',
    username: 'admin@prod.com',
    status: 'expired',
  };

  afterEach(() => {
    mockL10nT.mockImplementation(substituteL10n);
  });

  it('falls back to the bare org count, and opens Organizations, when there are no orgs', () => {
    expect(buildStatusBarLabel([], undefined, 'en')).toEqual({
      text: '$(flame) SandForge: 0 orgs',
      tooltip: 'SandForge — Click to connect an org in Organizations',
      command: 'sandforge.openOrgs',
    });
  });

  it('keeps the bare count when no org is selected and none is connected', () => {
    const label = buildStatusBarLabel([expiredOrg], undefined, 'en');
    expect(label.text).toBe('$(flame) SandForge: 1 org');
    expect(label.tooltip).toBe('SandForge — Click to open Home');
    expect(label.command).toBe('sandforge.openHome');
  });

  it('opens Home, not Monitor, once an org is registered', () => {
    expect(buildStatusBarLabel([connectedOrg], 'o1', 'en').command).toBe('sandforge.openHome');
  });

  it('shows the selected org alias with the org count', () => {
    const label = buildStatusBarLabel([connectedOrg, expiredOrg], 'o2', 'en');
    expect(label.text).toBe('$(flame) SandForge: prod (2 orgs)');
    expect(label.tooltip).toBe('prod — admin@prod.com (session expired)');
  });

  it('falls back to the first connected org when nothing is selected', () => {
    const label = buildStatusBarLabel([expiredOrg, connectedOrg], undefined, 'en');
    expect(label.text).toBe('$(flame) SandForge: dev (2 orgs)');
    expect(label.tooltip).toBe('dev — admin@dev.com (connected)');
  });

  it('names no other org in place of the one chosen, once that one was removed', () => {
    const label = buildStatusBarLabel([connectedOrg], 'removed', 'en');
    expect(label.text).toBe('$(flame) SandForge: 1 org');
    expect(label.tooltip).toBe('SandForge — Click to open Home');
  });

  it('says every org status in words, never the stored one', () => {
    const tooltips = (['connected', 'expired', 'error', 'refreshing'] as const).map(
      (status) => buildStatusBarLabel([{ ...connectedOrg, status }], 'o1', 'en').tooltip,
    );
    expect(tooltips).toEqual([
      'dev — admin@dev.com (connected)',
      'dev — admin@dev.com (session expired)',
      'dev — admin@dev.com (connection error)',
      'dev — admin@dev.com (refreshing)',
    ]);
  });

  it('says the whole label in French, from the French host bundle', () => {
    speaking('fr');

    expect(buildStatusBarLabel([], undefined, 'fr')).toEqual({
      text: '$(flame) SandForge : 0 org',
      tooltip: 'SandForge — Cliquez pour connecter une org depuis la page Organisations',
      command: 'sandforge.openOrgs',
    });
    expect(buildStatusBarLabel([expiredOrg], undefined, 'fr')).toEqual({
      text: '$(flame) SandForge : 1 org',
      tooltip: 'SandForge — Cliquez pour ouvrir la page Accueil',
      command: 'sandforge.openHome',
    });
    const selected = buildStatusBarLabel([connectedOrg, expiredOrg], 'o2', 'fr');
    expect(selected.text).toBe('$(flame) SandForge : prod (2 orgs)');
    expect(selected.tooltip).toBe('prod — admin@prod.com (session expirée)');
    const statuses = (['connected', 'error', 'refreshing'] as const).map(
      (status) => buildStatusBarLabel([{ ...connectedOrg, status }], 'o1', 'fr').tooltip,
    );
    expect(statuses).toEqual([
      'dev — admin@dev.com (connectée)',
      'dev — admin@dev.com (erreur de connexion)',
      'dev — admin@dev.com (actualisation en cours)',
    ]);
  });

  it.each(['fr', 'de', 'es', 'pt-br', 'ja'])(
    'leaves no English word in any state of the label in %s',
    (language) => {
      const orgs = (statuses: StatusBarOrg['status'][]): StatusBarOrg[] =>
        statuses.map((status, i) => ({ ...connectedOrg, id: `o${i}`, status }));
      const states: Array<[StatusBarOrg[], string | undefined]> = [
        [[], undefined],
        [orgs(['expired']), undefined],
        [orgs(['connected']), undefined],
        [orgs(['connected', 'expired']), 'o1'],
        [orgs(['error', 'refreshing']), 'o0'],
        [orgs(['error', 'refreshing']), 'o1'],
      ];
      const english = states.map(([list, selected]) => buildStatusBarLabel(list, selected, 'en'));

      speaking(language);
      const translated = states.map(([list, selected]) =>
        buildStatusBarLabel(list, selected, language),
      );

      // The alias and username are the org's own; everything else is the bundle's.
      for (const [i, label] of translated.entries()) {
        expect(label.tooltip).not.toBe(english[i].tooltip);
        expect(label.command).toBe(english[i].command);
      }
      // Spanish and Portuguese write "SandForge:" and "org" as English does, so
      // their bar reads the same; French spaces its colon, German and Japanese
      // name the org with a word of their own.
      if (language !== 'es' && language !== 'pt-br') {
        for (const [i, label] of translated.entries()) {
          expect(label.text).not.toBe(english[i].text);
        }
      }
    },
  );

  it('counts by the plural rule of the editor’s language, where 0 is singular in French and Portuguese', () => {
    const counted = (count: number, language: string): string =>
      buildStatusBarLabel(
        Array.from({ length: count }, (_, i) => ({ ...expiredOrg, id: `o${i}` })),
        undefined,
        language,
      ).text;

    expect([0, 1, 2].map((count) => counted(count, 'en'))).toEqual([
      '$(flame) SandForge: 0 orgs',
      '$(flame) SandForge: 1 org',
      '$(flame) SandForge: 2 orgs',
    ]);
    // The source strings are shown, so the key each count asks for is what tells.
    expect([0, 1, 2].map((count) => counted(count, 'fr'))).toEqual([
      '$(flame) SandForge: 0 org',
      '$(flame) SandForge: 1 org',
      '$(flame) SandForge: 2 orgs',
    ]);
    // VS Code names Brazilian Portuguese in lower case.
    expect(counted(0, 'pt-br')).toBe('$(flame) SandForge: 0 org');
    expect(counted(0, 'de')).toBe('$(flame) SandForge: 0 orgs');
  });

  it('asks Japanese for the one form it has, whatever the count', () => {
    mockL10nT.mockClear();
    buildStatusBarLabel([expiredOrg], undefined, 'ja');
    buildStatusBarLabel([connectedOrg], 'o1', 'ja');

    expect(mockL10nT).toHaveBeenCalledWith('SandForge: {0} orgs', 1);
    expect(mockL10nT).toHaveBeenCalledWith('SandForge: {0} ({1} orgs)', 'dev', 1);
    expect(mockL10nT).not.toHaveBeenCalledWith('SandForge: {0} org', 1);
  });

  it('counts by the English rule in a language the extension ships no bundle for', () => {
    // Russian takes its singular for 21; VS Code shows that editor the English strings.
    const orgs = Array.from({ length: 21 }, (_, i) => ({ ...expiredOrg, id: `o${i}` }));

    expect(buildStatusBarLabel(orgs, undefined, 'ru').text).toBe('$(flame) SandForge: 21 orgs');
    expect(buildStatusBarLabel(orgs, undefined, undefined).text).toBe(
      '$(flame) SandForge: 21 orgs',
    );
  });
});

/**
 * `vscode.l10n.t` as VS Code answers in an editor set to `language`: the
 * shipped host bundle's text, and a failed test for a string it lacks, which
 * the host would show in English.
 */
function speaking(language: string): void {
  const bundle = JSON.parse(
    readFileSync(join(__dirname, '..', 'l10n', `bundle.l10n.${language}.json`), 'utf8'),
  ) as Record<string, string>;
  mockL10nT.mockImplementation((message: string, ...args: unknown[]) => {
    const text = bundle[message];
    if (text === undefined) throw new Error(`bundle.l10n.${language}.json has no "${message}"`);
    return substituteL10n(text, ...args);
  });
}

/** A packaged locales folder holding the error catalogue's rowLocked action in English and French. */
function writeLocales(root: string): string {
  const dir = join(root, 'webview-dist', 'locales');
  mkdirSync(dir, { recursive: true });
  const english = { errors: { rowLocked: { action: 'Run again in a moment.' } } };
  const french = { errors: { rowLocked: { action: 'Relancez dans un instant.' } } };
  writeFileSync(join(dir, 'en.json'), JSON.stringify(english));
  writeFileSync(join(dir, 'fr.json'), JSON.stringify(packCatalogue(english, french)));
  return dir;
}

describe('localizedFixSuggestion', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fix-suggestion-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('says what the catalogue says to do in the words the panel’s hint uses, in its language', async () => {
    // The host's own table was in English, other advice than the panel's
    // hint gave under the same failure.
    const dir = writeLocales(root);

    const line = await localizedFixSuggestion(
      { source: 'catalogue', code: 'UNABLE_TO_LOCK_ROW', actionKey: 'errors.rowLocked.action' },
      dir,
      'fr',
    );

    expect(line).toBe('Relancez dans un instant.');
  });

  it('leaves a model answer alone — it is already written in the UI language', async () => {
    const line = await localizedFixSuggestion(
      { source: 'model', text: 'reduce the batch size' },
      root,
      'fr',
    );

    expect(line).toBe('reduce the batch size');
  });

  it('says nothing when the catalogue’s text cannot be read', async () => {
    const line = await localizedFixSuggestion(
      { source: 'catalogue', code: 'UNABLE_TO_LOCK_ROW', actionKey: 'errors.rowLocked.action' },
      root,
      'fr',
    );

    expect(line).toBeUndefined();
  });
});

describe('what a Real-Time session says', () => {
  afterEach(async () => {
    mockL10nT.mockImplementation(substituteL10n);
    await deactivate();
  });

  it('is said in the language of the editor', async () => {
    speaking('fr');
    const registered = vi.spyOn(ExtensionHandlers.prototype, 'registerAll');
    const posted = vi.spyOn(MessageBroker.prototype, 'postToWebview');
    try {
      activate(createContext());
      const { realtimeHandler } = registered.mock.contexts[0] as unknown as {
        realtimeHandler: RealtimeHandler;
      };

      await realtimeHandler.handle(
        inboundRequest({
          id: 'decide-1',
          type: 'realtime:resolve-conflict',
          timestamp: Date.now(),
          payload: { conflictId: 'Lead:00Q:1', resolution: 'source_wins' },
        } as BaseMessage),
      );

      expect(posted.mock.calls.map(([message]) => message)).toContainEqual(
        expect.objectContaining({
          type: 'notification',
          payload: expect.objectContaining({
            title: 'Sync temps réel',
            message:
              "La décision sur Lead:00Q:1 n'a pas été appliquée : Aucune session temps réel n'est en cours : la modification qu'elle retenait a été abandonnée à son arrêt.",
          }),
        }),
      );
    } finally {
      registered.mockRestore();
      posted.mockRestore();
    }
  });
});

describe('the fix suggestion notification', () => {
  let root: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    await deactivate();
    brokerOptions.length = 0;
    root = mkdtempSync(join(tmpdir(), 'fix-notification-'));
    writeLocales(root);
  });

  afterEach(async () => {
    mockL10nT.mockImplementation(substituteL10n);
    const vscode = await import('vscode');
    (vscode.env as { language?: string }).language = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  /** Activates in a French editor whose extension folder holds the packaged locales. */
  async function activateInFrench() {
    const vscode = await import('vscode');
    (vscode.env as { language?: string }).language = 'fr';
    const context = createContext();
    (context as { extensionUri: unknown }).extensionUri = {
      fsPath: root,
      toString: () => `file://${root}`,
    };
    activate(context);
    mockL10nT.mockImplementation(
      (message: string, ...args: unknown[]) => `[fr] ${substituteL10n(message, ...args)}`,
    );
    expect(brokerOptions.at(-1)?.showFixSuggestion).toBeTypeOf('function');
    return {
      notify: brokerOptions.at(-1)?.showFixSuggestion,
      shown: vi.mocked(vscode.window.showInformationMessage),
    };
  }

  it('shows a code the catalogue explains in the panels’ language', async () => {
    const { notify, shown } = await activateInFrench();

    notify?.({
      source: 'catalogue',
      code: 'UNABLE_TO_LOCK_ROW',
      actionKey: 'errors.rowLocked.action',
    });

    await vi.waitFor(() =>
      expect(shown).toHaveBeenCalledWith(
        '[fr] SandForge: suggested fix for a known Salesforce error — Relancez dans un instant.',
      ),
    );
  });

  it('shows a model answer as the model wrote it', async () => {
    const { notify, shown } = await activateInFrench();

    notify?.({ source: 'model', text: 'réduire la taille des lots' });

    await vi.waitFor(() =>
      expect(shown).toHaveBeenCalledWith(
        '[fr] SandForge: fix suggested by the AI model — réduire la taille des lots',
      ),
    );
  });
});
