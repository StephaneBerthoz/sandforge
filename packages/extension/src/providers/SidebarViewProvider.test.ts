import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as vscode from 'vscode';
import type { RecoveryProgress, SalesforceOrg } from '@sandforge/shared';
import {
  LAST_CHECKPOINT_CACHE_MS,
  SidebarViewProvider,
  sidebarAfterRefreshSource,
  type SidebarAfterRefreshSource,
  type SidebarCliOrgSource,
  type SidebarLastCheckpoint,
  type SidebarLastRun,
} from './SidebarViewProvider';
import type { CliOrgOnFile } from '../core/connection/sfCliOrgs';
import { packCatalogue } from '../core/i18n/packedCatalogue';
import { SIDEBAR_ROUTE_COMMANDS } from '../composition/moduleCommands';
import { MessageBroker } from '../bridge/MessageBroker';

describe('SidebarViewProvider', () => {
  // Partial mock: Uri used only as an opaque value (localResourceRoots + joinPath base)
  const extensionUri = { toString: () => '/ext' } as unknown as vscode.Uri;
  const uriJoinPath = (base: unknown, ...segments: string[]) =>
    // Partial mock: only toString() exercised by buildHtml
    ({ toString: () => `${String(base)}/${segments.join('/')}` }) as unknown as vscode.Uri;
  const executeCommand = vi.fn().mockResolvedValue(undefined);

  let provider: SidebarViewProvider;
  let mockWebview: Record<string, unknown>;
  let mockWebviewView: Record<string, unknown>;
  let messageHandler: ((msg: Record<string, unknown>) => void) | undefined;
  let disposeHandler: (() => void) | undefined;
  let visibilityHandler: (() => void) | undefined;

  function createMockView(): Record<string, unknown> {
    const webview = {
      options: {},
      cspSource: 'https://test',
      asWebviewUri: (uri: unknown) => uri,
      html: '',
      onDidReceiveMessage: vi.fn((handler: (msg: Record<string, unknown>) => void) => {
        messageHandler = handler;
        return { dispose: vi.fn() };
      }),
      postMessage: vi.fn(),
    };
    return {
      webview,
      onDidDispose: vi.fn((handler: () => void) => {
        disposeHandler = handler;
        return { dispose: vi.fn() };
      }),
      visible: true,
      onDidChangeVisibility: vi.fn((handler: () => void) => {
        visibilityHandler = handler;
        return { dispose: vi.fn() };
      }),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    messageHandler = undefined;
    disposeHandler = undefined;
    visibilityHandler = undefined;

    mockWebviewView = createMockView();
    mockWebview = mockWebviewView.webview as Record<string, unknown>;

    provider = new SidebarViewProvider(extensionUri, uriJoinPath, executeCommand);
  });

  it('sets webview HTML with sidepanel module on resolve', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    expect(mockWebview.html).toContain('__SANDFORGE_MODULE__="sidepanel"');
    expect(mockWebview.html).toContain('sidepanel.js');
    expect(mockWebview.html).toContain('sidepanel.css');
    // One classic file: the sidebar loads no page on demand.
    expect(mockWebview.html).not.toContain('type="module"');
  });

  it('enables scripts and limits local resource roots to the webview bundle', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    expect((mockWebview.options as Record<string, unknown>).enableScripts).toBe(true);
    const roots = (mockWebview.options as { localResourceRoots: unknown[] }).localResourceRoots;
    expect(roots.map(String)).toEqual(['/ext/webview-dist']);
  });

  it('announces the VS Code display language to the sidebar shell', () => {
    const withLanguage = new SidebarViewProvider(
      extensionUri,
      uriJoinPath,
      executeCommand,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => 'ja',
    );
    withLanguage.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    expect(mockWebview.html).toContain('window.__SANDFORGE_EDITOR_LANGUAGE__="ja"');
  });

  it('announces the editor’s URI scheme to the sidebar shell once it is set', () => {
    provider.setUriScheme('vscode-insiders');
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    expect(mockWebview.html).toContain('window.__SANDFORGE_URI_SCHEME__="vscode-insiders"');
  });

  it('executes correct command on sidebar:navigate message', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    expect(messageHandler).toBeDefined();

    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'monitor' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openMonitor');

    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'forge' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openForge');

    // Grappe's page is retired: a launcher still asking for it lands on Home.
    executeCommand.mockClear();
    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'grappe' } });
    expect(executeCommand.mock.calls).toEqual([['sandforge.openHome']]);

    // Routes that used to fall back to Monitor now have their own commands.
    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'seed' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openSeed');

    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'sync' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openSync');

    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'autopilot' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openAutopilot');

    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'migration' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openMigration');
  });

  it('executes the mapped command for every known sidebar route', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

    for (const [route, command] of Object.entries(SIDEBAR_ROUTE_COMMANDS)) {
      executeCommand.mockClear();
      messageHandler!({ type: 'sidebar:navigate', payload: { route } });
      expect(executeCommand).toHaveBeenCalledWith(command);
    }
  });

  it('opens Home for a route it does not know', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'does-not-exist' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openHome');
    expect(executeCommand).not.toHaveBeenCalledWith('sandforge.openMonitor');
  });

  it('opens Home, not Monitor, for Open Full UI', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    messageHandler!({ type: 'sidebar:openFull' });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openHome');
    expect(executeCommand).not.toHaveBeenCalledWith('sandforge.openMonitor');
  });

  it("passes the launcher's first-card intent to the command, and refuses any other", () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

    messageHandler!({
      type: 'sidebar:navigate',
      payload: { route: 'orgs', intent: { orgAction: 'import-cli' } },
    });
    expect(executeCommand).toHaveBeenLastCalledWith('sandforge.openOrgs', {
      orgAction: 'import-cli',
    });

    messageHandler!({
      type: 'sidebar:navigate',
      payload: { route: 'orgs', intent: { orgAction: 'import-cli', extra: 1 } },
    });
    expect(executeCommand).toHaveBeenLastCalledWith('sandforge.openOrgs');
  });

  it("passes the hero's fill of an org to Seed's command", () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

    messageHandler!({
      type: 'sidebar:navigate',
      payload: { route: 'seed', intent: { seedMode: 'fill', targetOrgId: 'org-dev' } },
    });

    expect(executeCommand).toHaveBeenLastCalledWith('sandforge.openSeed', {
      seedMode: 'fill',
      targetOrgId: 'org-dev',
    });
  });

  it('routes home to a command of its own', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    messageHandler!({ type: 'sidebar:navigate', payload: { route: 'home' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openHome');
  });

  it('executes sandforge.openOrgInBrowser with the orgId on sidebar:openOrgInBrowser', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

    messageHandler!({ type: 'sidebar:openOrgInBrowser', payload: { orgId: 'org-42' } });
    expect(executeCommand).toHaveBeenCalledWith('sandforge.openOrgInBrowser', 'org-42');
  });

  it('ignores sidebar:openOrgInBrowser without an orgId', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

    messageHandler!({ type: 'sidebar:openOrgInBrowser', payload: {} });
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it('answers sidebar:requestSettings with the settings blob when a getter is wired', () => {
    const settingsGetter = vi.fn(() => ({ settings: { language: 'fr' } }));
    const settingsProvider = new SidebarViewProvider(
      extensionUri,
      uriJoinPath,
      executeCommand,
      undefined,
      undefined,
      undefined,
      settingsGetter,
    );
    settingsProvider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

    messageHandler!({ type: 'sidebar:requestSettings' });

    expect(settingsGetter).toHaveBeenCalledTimes(1);
    // Nothing of Grappe: its page is retired, and the launcher lists it no more.
    expect(mockWebview.postMessage).toHaveBeenCalledWith({
      type: 'settings:response',
      payload: { settings: { settings: { language: 'fr' } } },
    });
  });

  it('says how many orgs the CLI holds while no org is registered, and asks nothing once one is', async () => {
    const counter = vi.fn(() => Promise.resolve(4));
    const registered: Record<string, unknown>[] = [];
    const cliProvider = new SidebarViewProvider(
      extensionUri,
      uriJoinPath,
      executeCommand,
      () => registered,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      counter,
    );
    cliProvider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

    messageHandler!({ type: 'sidebar:requestOrgs' });
    await vi.waitFor(() =>
      expect(mockWebview.postMessage).toHaveBeenCalledWith({
        type: 'sidebar:cliOrgs',
        payload: { count: 4 },
      }),
    );

    registered.push({ id: 'org-1' });
    messageHandler!({ type: 'sidebar:requestOrgs' });
    expect(counter).toHaveBeenCalledTimes(1);
  });

  it('ignores sidebar:requestSettings when no settings getter is wired', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    messageHandler!({ type: 'sidebar:requestSettings' });
    expect(mockWebview.postMessage).not.toHaveBeenCalled();
  });

  it('posts message to webview when visible', () => {
    provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    const settings = { type: 'settings:response', payload: { settings: {} } } as const;
    provider.postMessage(settings);
    expect(mockWebview.postMessage).toHaveBeenCalledWith(settings);
  });

  it('does nothing when posting before resolve', () => {
    // No resolveWebviewView called
    expect(() =>
      provider.postMessage({ type: 'settings:response', payload: { settings: {} } }),
    ).not.toThrow();
  });

  it('has correct static viewType', () => {
    expect(SidebarViewProvider.viewType).toBe('sandforge.sidebarView');
  });

  describe('each time the view is shown', () => {
    function withShown(onShown: () => void): SidebarViewProvider {
      return new SidebarViewProvider(
        extensionUri,
        uriJoinPath,
        executeCommand,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        onShown,
      );
    }

    it('says so as it resolves, and again when it is made visible, never when it is hidden', () => {
      const onShown = vi.fn();
      withShown(onShown).resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      expect(onShown).toHaveBeenCalledTimes(1);

      mockWebviewView.visible = false;
      visibilityHandler!();
      expect(onShown).toHaveBeenCalledTimes(1);

      mockWebviewView.visible = true;
      visibilityHandler!();
      expect(onShown).toHaveBeenCalledTimes(2);
    });

    it('stops listening to a view once it is disposed', () => {
      const onShown = vi.fn();
      withShown(onShown).resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      const subscription = vi.mocked(
        mockWebviewView.onDidChangeVisibility as (h: () => void) => { dispose: () => void },
      ).mock.results[0]!.value as { dispose: ReturnType<typeof vi.fn> };

      disposeHandler!();
      expect(subscription.dispose).toHaveBeenCalledTimes(1);
    });
  });

  describe('broker registration (outbound-only)', () => {
    let broker: MessageBroker;
    let brokeredProvider: SidebarViewProvider;

    beforeEach(() => {
      broker = new MessageBroker();
      brokeredProvider = new SidebarViewProvider(
        extensionUri,
        uriJoinPath,
        executeCommand,
        undefined,
        undefined,
        broker,
      );
    });

    it('registers the view with the broker on resolve, without inbound subscription', () => {
      brokeredProvider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

      expect(broker.panelCount).toBe(1);
      // Only the provider's own raw subscription exists (navigation/org
      // messages) — the broker must not add a second, validating one.
      expect(mockWebview.onDidReceiveMessage).toHaveBeenCalledTimes(1);

      // Broadcasts reach the sidebar webview.
      const broadcast = { id: 'b-1', type: 'operation:started', timestamp: Date.now() };
      broker.postToWebview(broadcast as never);
      expect(mockWebview.postMessage).toHaveBeenCalledWith(broadcast);
    });

    it('releases the broker registration when the view is disposed', () => {
      brokeredProvider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      expect(broker.panelCount).toBe(1);

      // VSCode destroys WebviewViews when they are hidden.
      disposeHandler!();

      expect(broker.panelCount).toBe(0);
      // The dead view no longer receives direct posts either.
      brokeredProvider.postMessage({ type: 'org:list:response', payload: { orgs: [] } });
      expect(mockWebview.postMessage).not.toHaveBeenCalled();
    });

    it('disposes the previous registration when the view is re-resolved', () => {
      brokeredProvider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      const secondView = createMockView();

      brokeredProvider.resolveWebviewView(secondView as never, {} as never, {} as never);

      // Exactly one live registration: the re-resolved view, not both.
      expect(broker.panelCount).toBe(1);

      const broadcast = { id: 'b-2', type: 'operation:completed', timestamp: Date.now() };
      broker.postToWebview(broadcast as never);
      expect((secondView.webview as Record<string, unknown>).postMessage).toHaveBeenCalledWith(
        broadcast,
      );
      expect(mockWebview.postMessage).not.toHaveBeenCalled();
    });

    it('releases the registration on provider dispose()', () => {
      brokeredProvider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      expect(broker.panelCount).toBe(1);

      brokeredProvider.dispose();

      expect(broker.panelCount).toBe(0);
    });
  });

  describe('the line under Checkpoints', () => {
    const CHECKPOINT: SidebarLastCheckpoint = {
      checkpointId: 'ck-20261028-120000-0001',
      name: 'Before UAT',
      takenAt: '2026-10-28T12:00:00.000Z',
    };
    /** What the store holds, by registered org: a take or a deletion changes it. */
    let held: Map<string, SidebarLastCheckpoint>;
    let getter: ReturnType<
      typeof vi.fn<(orgId: string) => Promise<SidebarLastCheckpoint | undefined>>
    >;
    let lineProvider: SidebarViewProvider;

    /** A provider whose line is read by `read`. */
    function providerReading(
      read: (orgId: string) => Promise<SidebarLastCheckpoint | undefined>,
    ): SidebarViewProvider {
      return new SidebarViewProvider(
        extensionUri,
        uriJoinPath,
        executeCommand,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        read,
      );
    }

    /** The answers the view `view` was posted for the line, in order. */
    function answers(view: Record<string, unknown> = mockWebview): unknown[] {
      return vi
        .mocked(view.postMessage as (message: { type: string; payload: unknown }) => void)
        .mock.calls.map(([message]) => message)
        .filter((message) => message.type === 'sidebar:lastCheckpoint')
        .map((message) => message.payload);
    }

    /** Ask the line of `orgId` as the sidebar does, and give back the answer it gets. */
    async function ask(orgId: string, view: Record<string, unknown> = mockWebview) {
      const before = answers(view).length;
      messageHandler!({ type: 'sidebar:requestLastCheckpoint', payload: { orgId } });
      await vi.waitFor(() => expect(answers(view)).toHaveLength(before + 1));
      return answers(view)[before];
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.parse('2026-10-28T14:00:00.000Z'));
      held = new Map();
      getter = vi.fn((orgId: string) => Promise.resolve(held.get(orgId)));
      lineProvider = providerReading(getter);
      lineProvider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('answers the org’s latest checkpoint the store holds, and no checkpoint for an org with none', async () => {
      held.set('org-1', CHECKPOINT);

      expect(await ask('org-1')).toEqual({ orgId: 'org-1', checkpoint: CHECKPOINT });
      expect(await ask('org-2')).toEqual({ orgId: 'org-2' });
      expect(getter.mock.calls.map(([orgId]) => orgId)).toEqual(['org-1', 'org-2']);

      // A request that names no org reads nothing.
      messageHandler!({ type: 'sidebar:requestLastCheckpoint', payload: {} });
      messageHandler!({ type: 'sidebar:requestLastCheckpoint', payload: { orgId: 7 } });
      expect(getter).toHaveBeenCalledTimes(2);
    });

    it('answers from what it read within the minute, and reads the store again once the minute is over', async () => {
      // The clock as the read begins: waiting for an answer moves it on.
      const readAt = Date.now();
      expect(await ask('org-1')).toEqual({ orgId: 'org-1' });
      // A take from the command line: this window is told nothing of it.
      held.set('org-1', CHECKPOINT);

      vi.setSystemTime(readAt + LAST_CHECKPOINT_CACHE_MS - 1);
      expect(await ask('org-1')).toEqual({ orgId: 'org-1' });
      expect(getter).toHaveBeenCalledTimes(1);

      vi.setSystemTime(readAt + LAST_CHECKPOINT_CACHE_MS);
      expect(await ask('org-1')).toEqual({ orgId: 'org-1', checkpoint: CHECKPOINT });
      expect(getter).toHaveBeenCalledTimes(2);
      expect(LAST_CHECKPOINT_CACHE_MS).toBe(60_000);
    });

    it('reads again at once, and tells the org the sidebar shows, when the checkpoints change in this window', async () => {
      // Nothing asked yet: nothing to tell, nothing read.
      lineProvider.checkpointsChanged();
      expect(getter).not.toHaveBeenCalled();
      expect(answers()).toEqual([]);

      await ask('org-2');
      expect(await ask('org-1')).toEqual({ orgId: 'org-1' });
      held.set('org-1', CHECKPOINT);

      lineProvider.checkpointsChanged();

      // Told without asking, within the minute what was read would last.
      await vi.waitFor(() => expect(answers()).toHaveLength(3));
      expect(answers()[2]).toEqual({ orgId: 'org-1', checkpoint: CHECKPOINT });
      // The other org's read is let go too: asked again, it is read again.
      await ask('org-2');
      expect(getter.mock.calls.map(([orgId]) => orgId)).toEqual([
        'org-2',
        'org-1',
        'org-1',
        'org-2',
      ]);
    });

    it('keeps what it read across views: VS Code recreates the view at each reveal', async () => {
      held.set('org-1', CHECKPOINT);
      await ask('org-1');

      const revealed = createMockView();
      lineProvider.resolveWebviewView(revealed as never, {} as never, {} as never);

      const view = revealed.webview as Record<string, unknown>;
      expect(await ask('org-1', view)).toEqual({ orgId: 'org-1', checkpoint: CHECKPOINT });
      expect(getter).toHaveBeenCalledTimes(1);
    });

    it('neither keeps nor answers a read the checkpoints changed under: the read the change began answers', async () => {
      let finishStale: (checkpoint: SidebarLastCheckpoint | undefined) => void = () => undefined;
      getter.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishStale = resolve;
          }),
      );
      messageHandler!({ type: 'sidebar:requestLastCheckpoint', payload: { orgId: 'org-1' } });
      await vi.waitFor(() => expect(getter).toHaveBeenCalledTimes(1));
      // A take kept while the store was being listed.
      held.set('org-1', CHECKPOINT);
      lineProvider.checkpointsChanged();
      await vi.waitFor(() => expect(answers()).toHaveLength(1));
      expect(answers()[0]).toEqual({ orgId: 'org-1', checkpoint: CHECKPOINT });

      // The read begun before the take ends now, on the store before it.
      finishStale(undefined);
      await Promise.resolve();
      await Promise.resolve();
      expect(answers()).toHaveLength(1);

      expect(await ask('org-1')).toEqual({ orgId: 'org-1', checkpoint: CHECKPOINT });
      expect(getter).toHaveBeenCalledTimes(2);
    });

    it('says the store could not be read, apart from an org with no checkpoint, and reads it again the next time', async () => {
      // Answered as "no checkpoint", the launcher offered a take of an org it
      // could not read, where Home, told of the failure, offered the fill.
      held.set('org-1', CHECKPOINT);
      getter.mockRejectedValueOnce(new Error('The checkpoints cannot be kept in the store'));

      expect(await ask('org-1')).toEqual({ orgId: 'org-1', unread: true });
      expect(await ask('org-1')).toEqual({ orgId: 'org-1', checkpoint: CHECKPOINT });
      expect(getter).toHaveBeenCalledTimes(2);
    });
  });

  it('says it read no checkpoint when it has no store to read, so the launcher does not wait on it', async () => {
    const bare = new SidebarViewProvider(extensionUri, uriJoinPath, executeCommand);
    const view = createMockView();
    bare.resolveWebviewView(view as never, {} as never, {} as never);
    const posted = (): unknown[] =>
      vi
        .mocked(
          (view.webview as Record<string, unknown>).postMessage as (message: {
            type: string;
            payload: unknown;
          }) => void,
        )
        .mock.calls.map(([message]) => message)
        .filter((message) => message.type === 'sidebar:lastCheckpoint')
        .map((message) => message.payload);

    messageHandler!({ type: 'sidebar:requestLastCheckpoint', payload: { orgId: 'org-1' } });

    await vi.waitFor(() => expect(posted()).toEqual([{ orgId: 'org-1', unread: true }]));
  });

  describe('the Activity line', () => {
    const RUN: SidebarLastRun = {
      id: 'e-1',
      action: 'seed_execute',
      module: 'seed',
      outcome: 'success',
      timestamp: '2026-12-01T10:00:00.000Z',
    };

    /** A provider whose Activity line is read by `read`. */
    function providerReading(read: (orgId: string) => SidebarLastRun | undefined) {
      const provider = new SidebarViewProvider(
        extensionUri,
        uriJoinPath,
        executeCommand,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        read,
      );
      provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      return provider;
    }

    /** The answers posted for the line, in order. */
    const answers = (): unknown[] =>
      vi
        .mocked(mockWebview.postMessage as (message: { type: string; payload: unknown }) => void)
        .mock.calls.map(([message]) => message)
        .filter((message) => message.type === 'sidebar:lastRun')
        .map((message) => message.payload);

    it("answers the last run that wrote to the org, from this machine's trail, and none for an org with none", () => {
      const read = vi.fn((orgId: string) => (orgId === 'org-1' ? RUN : undefined));
      providerReading(read);

      messageHandler!({ type: 'sidebar:requestLastRun', payload: { orgId: 'org-1' } });
      messageHandler!({ type: 'sidebar:requestLastRun', payload: { orgId: 'org-2' } });
      messageHandler!({ type: 'sidebar:requestLastRun', payload: {} });

      expect(answers()).toEqual([{ orgId: 'org-1', run: RUN }, { orgId: 'org-2' }]);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('says the trail could not be read, never that no run wrote to the org', () => {
      providerReading(() => {
        throw new Error('unreadable');
      });

      messageHandler!({ type: 'sidebar:requestLastRun', payload: { orgId: 'org-1' } });

      expect(answers()).toEqual([{ orgId: 'org-1', unread: true }]);
    });
  });

  describe('the "New in your CLI" line', () => {
    /** An org as the CLI's files list it. */
    const onFile = (
      username: string,
      presumed: CliOrgOnFile['presumed'],
      extra: Partial<CliOrgOnFile> = {},
    ): CliOrgOnFile => ({
      orgId: `00D${username.slice(0, 3)}00000000001AAA`.slice(0, 18),
      username,
      host: 'x.my.salesforce.com',
      presumed,
      writtenAt: 0,
      ...extra,
    });

    /** An org as the import saved it. */
    const saved = (id: string, orgType: SalesforceOrg['orgType']): SalesforceOrg =>
      ({
        id,
        orgId: id,
        alias: 'feature-x',
        username: 'scratch@acme.test',
        orgType,
        status: 'connected',
        metadata: { apiVersion: '62.0', edition: '' },
      }) as unknown as SalesforceOrg;

    const REGISTERED = { id: 'org-1', orgId: '00Dreg0000000001AAA', username: 'admin@acme.test' };

    const FILES = [
      onFile('scratch@acme.test', 'scratch', { alias: 'feature-x' }),
      onFile('admin@client.test', 'production', { alias: 'client-prod' }),
      onFile('dev@acme.test', 'developer', { orgId: '00Ddev0000000002AAA' }),
      // Held already: of the kinds the line offers, so only `held()` keeps them out.
      onFile('other@acme.test', 'scratch', { orgId: REGISTERED.orgId }),
      onFile('ADMIN@acme.test', 'developer', { orgId: '00Dref0000000003AAA' }),
      // A sandbox new in the CLI: a client's, maybe a copy of production.
      onFile('qa@client.test.qa', 'sandbox', { alias: 'client-qa', orgId: '00Dsbx0000000004AAA' }),
    ];

    /** A provider whose CLI lists `files`, with `registry` registered. */
    function providerOn(
      source: Partial<SidebarCliOrgSource>,
      registry: Array<Record<string, unknown>> = [REGISTERED],
      onSelected = vi.fn(),
    ) {
      const cli: SidebarCliOrgSource = {
        list: vi.fn(async () => FILES),
        importOne: vi.fn(async () => ({ error: 'not expected' })),
        ...source,
      };
      const provider = new SidebarViewProvider(
        extensionUri,
        uriJoinPath,
        executeCommand,
        () => registry,
        onSelected,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        cli,
      );
      provider.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      return { provider, cli, onSelected };
    }

    /** The payloads posted on `type`, in order. */
    const postedOn = (type: string): unknown[] =>
      vi
        .mocked(mockWebview.postMessage as (message: { type: string; payload: unknown }) => void)
        .mock.calls.map(([message]) => message)
        .filter((message) => message.type === type)
        .map((message) => message.payload);

    it('tells the scratch orgs and Developer Editions of the CLI SandForge does not hold, never a sandbox nor a production org', async () => {
      const { cli } = providerOn({});

      messageHandler!({ type: 'sidebar:requestOrgs' });

      await vi.waitFor(() => expect(postedOn('sidebar:newCliOrgs')).toHaveLength(1));
      expect(postedOn('sidebar:newCliOrgs')).toEqual([
        {
          orgs: [
            { username: 'scratch@acme.test', name: 'feature-x', presumed: 'scratch' },
            // No alias: named by its Organization Id, never its username.
            { username: 'dev@acme.test', name: '00Ddev0000000002AAA', presumed: 'developer' },
          ],
        },
      ]);
      // Told, not imported: only the click imports.
      expect(cli.importOne).not.toHaveBeenCalled();
    });

    it('tells them while no org is registered too, for the first card, and imports nothing', async () => {
      const { cli } = providerOn({}, []);

      messageHandler!({ type: 'sidebar:requestOrgs' });

      await vi.waitFor(() => expect(postedOn('sidebar:newCliOrgs')).toHaveLength(1));
      expect(postedOn('sidebar:newCliOrgs')).toEqual([
        {
          orgs: [
            { username: 'scratch@acme.test', name: 'feature-x', presumed: 'scratch' },
            { username: 'dev@acme.test', name: '00Ddev0000000002AAA', presumed: 'developer' },
            // Held by nothing now: of the kinds offered, and new.
            { username: 'other@acme.test', name: '00Dreg0000000001AAA', presumed: 'scratch' },
            { username: 'ADMIN@acme.test', name: '00Dref0000000003AAA', presumed: 'developer' },
          ],
        },
      ]);
      expect(cli.importOne).not.toHaveBeenCalled();
    });

    it('tells an empty list while no org is registered and the CLI holds only a sandbox', async () => {
      providerOn({ list: vi.fn(async () => [FILES[1], FILES[5]]) }, []);

      messageHandler!({ type: 'sidebar:requestOrgs' });

      await vi.waitFor(() => expect(postedOn('sidebar:newCliOrgs')).toHaveLength(1));
      expect(postedOn('sidebar:newCliOrgs')).toEqual([{ orgs: [] }]);
    });

    it('never offers a Dev Hub, and imports none whatever the click names', async () => {
      const hub = onFile('hub@acme.test', 'developer', {
        alias: 'my-hub',
        orgId: '00Dhub0000000005AAA',
        devHub: true,
      });
      const { cli } = providerOn({ list: vi.fn(async () => [hub, FILES[0]]) }, []);

      messageHandler!({ type: 'sidebar:requestOrgs' });
      await vi.waitFor(() => expect(postedOn('sidebar:newCliOrgs')).toHaveLength(1));
      expect(postedOn('sidebar:newCliOrgs')).toEqual([
        { orgs: [{ username: 'scratch@acme.test', name: 'feature-x', presumed: 'scratch' }] },
      ]);

      messageHandler!({ type: 'sidebar:importCliOrg', payload: { username: 'hub@acme.test' } });
      await vi.waitFor(() => expect(postedOn('sidebar:cliOrgImported')).toHaveLength(1));
      expect(postedOn('sidebar:cliOrgImported')).toEqual([
        { username: 'hub@acme.test', notNew: true },
      ]);
      expect(cli.importOne).not.toHaveBeenCalled();
    });

    it('imports the org clicked, alone, selects it, and opens Seed on its fill', async () => {
      const importOne = vi.fn(async () => ({ org: saved('00Dscr0000000001AAA', 'Scratch') }));
      const { onSelected } = providerOn({ importOne });

      messageHandler!({ type: 'sidebar:importCliOrg', payload: { username: 'scratch@acme.test' } });

      await vi.waitFor(() => expect(postedOn('sidebar:cliOrgImported')).toHaveLength(1));
      expect(importOne).toHaveBeenCalledTimes(1);
      expect(importOne).toHaveBeenCalledWith('scratch@acme.test');
      expect(onSelected).toHaveBeenCalledWith('00Dscr0000000001AAA');
      expect(postedOn('sidebar:cliOrgImported')).toEqual([
        { username: 'scratch@acme.test', orgId: '00Dscr0000000001AAA', filling: true },
      ]);
      expect(postedOn('org:list:response')).toEqual([
        { orgs: [REGISTERED], selectedOrgId: '00Dscr0000000001AAA' },
      ]);
      expect(executeCommand).toHaveBeenCalledWith(SIDEBAR_ROUTE_COMMANDS.seed, {
        seedMode: 'fill',
        targetOrgId: '00Dscr0000000001AAA',
      });
    });

    it.each([
      ['a production org, or one that could not be asked', 'Production'],
      ['a sandbox', 'Sandbox'],
    ] as const)(
      'opens no fill on an org that said, once imported, it is %s',
      async (_what, orgType) => {
        const importOne = vi.fn(async () => ({ org: saved('00Dscr0000000001AAA', orgType) }));
        const { onSelected } = providerOn({ importOne });

        messageHandler!({
          type: 'sidebar:importCliOrg',
          payload: { username: 'scratch@acme.test' },
        });

        await vi.waitFor(() => expect(postedOn('sidebar:cliOrgImported')).toHaveLength(1));
        expect(postedOn('sidebar:cliOrgImported')).toEqual([
          { username: 'scratch@acme.test', orgId: '00Dscr0000000001AAA', filling: false },
        ]);
        expect(onSelected).toHaveBeenCalledWith('00Dscr0000000001AAA');
        expect(executeCommand).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['an org taken for production', 'admin@client.test'],
      ['a sandbox new in the CLI', 'qa@client.test.qa'],
      ['an org SandForge holds by its Organization Id', 'other@acme.test'],
      ['an org SandForge holds by its username', 'ADMIN@acme.test'],
      ['a user the CLI does not hold', 'nobody@acme.test'],
    ])('imports nothing for %s, whatever the click names', async (_what, username) => {
      const { cli } = providerOn({});

      messageHandler!({ type: 'sidebar:importCliOrg', payload: { username } });

      await vi.waitFor(() => expect(postedOn('sidebar:cliOrgImported')).toHaveLength(1));
      expect(postedOn('sidebar:cliOrgImported')).toEqual([{ username, notNew: true }]);
      expect(cli.importOne).not.toHaveBeenCalled();
      expect(executeCommand).not.toHaveBeenCalled();
    });

    it('says why the import failed, and selects and opens nothing', async () => {
      const leftOut = [
        {
          org: 'feature-x',
          reason: { text: 'too slow', code: 'cliTimedOut' as const, params: { seconds: 30 } },
          next: 'importAgain' as const,
        },
      ];
      const importOne = vi.fn(async () => ({ error: 'the CLI gave no access token', leftOut }));
      const { onSelected } = providerOn({ importOne });

      messageHandler!({ type: 'sidebar:importCliOrg', payload: { username: 'scratch@acme.test' } });

      await vi.waitFor(() => expect(postedOn('sidebar:cliOrgImported')).toHaveLength(1));
      expect(postedOn('sidebar:cliOrgImported')).toEqual([
        { username: 'scratch@acme.test', error: 'the CLI gave no access token', leftOut },
      ]);
      expect(onSelected).not.toHaveBeenCalled();
      expect(executeCommand).not.toHaveBeenCalled();
    });

    it('starts no second import while one runs, and says so to the second click', async () => {
      let finish: (value: { org: SalesforceOrg }) => void = () => undefined;
      const importOne = vi.fn(
        () =>
          new Promise<{ org: SalesforceOrg }>((resolve) => {
            finish = resolve;
          }),
      );
      providerOn({ importOne });

      messageHandler!({ type: 'sidebar:importCliOrg', payload: { username: 'scratch@acme.test' } });
      await vi.waitFor(() => expect(importOne).toHaveBeenCalledTimes(1));
      messageHandler!({ type: 'sidebar:importCliOrg', payload: { username: 'dev@acme.test' } });
      // The second click is answered at once: its button is not left on "Importing…".
      expect(postedOn('sidebar:cliOrgImported')).toEqual([
        {
          username: 'dev@acme.test',
          error: expect.stringContaining('running'),
          failure: { code: 'importRunning' },
        },
      ]);
      finish({ org: saved('00Dscr0000000001AAA', 'Scratch') });

      await vi.waitFor(() => expect(postedOn('sidebar:cliOrgImported')).toHaveLength(2));
      expect(importOne).toHaveBeenCalledTimes(1);
    });
  });

  describe('the hero after a refresh', () => {
    const PROGRESS: RecoveryProgress = {
      orgId: 'org-2',
      alias: 'QASandbox',
      detectedAt: '2026-11-18T09:00:00.000Z',
      done: 2,
      total: 9,
    };
    /** What the source lists now. */
    let listed: RecoveryProgress[];
    /** Those listening for a change, as the source holds them. */
    let listeners: Set<() => void>;
    let source: SidebarAfterRefreshSource;

    /** A provider whose hero is told by `told`, with no org registered. */
    function providerTelling(told?: SidebarAfterRefreshSource): SidebarViewProvider {
      return new SidebarViewProvider(
        extensionUri,
        uriJoinPath,
        executeCommand,
        () => [{ id: 'org-2' }],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        told,
      );
    }

    /** The lists the view `view` was told, in order. */
    function told(view: Record<string, unknown> = mockWebview): unknown[] {
      return vi
        .mocked(view.postMessage as (message: { type: string; payload: unknown }) => void)
        .mock.calls.map(([message]) => message)
        .filter((message) => message.type === 'sidebar:afterRefresh')
        .map((message) => message.payload);
    }

    /** The source says its list may have changed. */
    const change = (): void => {
      for (const listener of listeners) listener();
    };

    beforeEach(() => {
      listed = [PROGRESS];
      listeners = new Set();
      source = {
        list: () => listed,
        onDidChange: (listener) => {
          listeners.add(listener);
          return { dispose: () => listeners.delete(listener) };
        },
      };
    });

    it('tells the launcher the sandboxes to bring back into service, after the org list it asked for', () => {
      providerTelling(source).resolveWebviewView(
        mockWebviewView as never,
        {} as never,
        {} as never,
      );

      messageHandler!({ type: 'sidebar:requestOrgs' });

      const types = vi
        .mocked(mockWebview.postMessage as (message: { type: string }) => void)
        .mock.calls.map(([message]) => message.type);
      expect(types).toEqual(['org:list:response', 'sidebar:afterRefresh']);
      expect(told()).toEqual([[PROGRESS]]);
    });

    it('tells it again each time the list may have changed, while a view is shown', () => {
      const telling = providerTelling(source);
      // Nothing to tell before a view: the next one asks with the org list.
      change();
      telling.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      expect(told()).toEqual([]);

      listed = [{ ...PROGRESS, done: 3 }];
      change();
      expect(told()).toEqual([[{ ...PROGRESS, done: 3 }]]);

      // Every step done: the empty list takes the hero away.
      listed = [];
      change();
      expect(told()).toEqual([[{ ...PROGRESS, done: 3 }], []]);

      disposeHandler!();
      change();
      expect(told()).toHaveLength(2);
    });

    it('stops listening once the provider is disposed', () => {
      const telling = providerTelling(source);
      expect(listeners.size).toBe(1);

      telling.dispose();

      expect(listeners.size).toBe(0);
    });

    it('tells the launcher nothing when the list cannot be read, and keeps answering the org list', () => {
      providerTelling({
        ...source,
        list: () => {
          throw new Error('unreadable');
        },
      }).resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

      messageHandler!({ type: 'sidebar:requestOrgs' });

      expect(told()).toEqual([]);
      expect(mockWebview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'org:list:response' }),
      );
    });

    it('tells nothing of refreshes when no source is wired', () => {
      providerTelling().resolveWebviewView(mockWebviewView as never, {} as never, {} as never);
      messageHandler!({ type: 'sidebar:requestOrgs' });
      expect(told()).toEqual([]);
    });
  });

  describe('sidebarAfterRefreshSource', () => {
    const progressOf = (orgId: string): RecoveryProgress | undefined =>
      orgId === 'org-sbx'
        ? { orgId, alias: 'QASandbox', detectedAt: '2026-11-18T09:00:00.000Z', done: 0, total: 9 }
        : undefined;

    it('lists the progress of each registered org that has one, in the orgs’ order', () => {
      const listed = sidebarAfterRefreshSource({
        progress: { progressOf },
        orgIds: () => ['org-dev', 'org-sbx', 'org-prod'],
        onRefreshDetected: () => () => undefined,
      }).list();

      expect(listed.map((progress) => progress.orgId)).toEqual(['org-sbx']);
    });

    it('says a change on each refresh noticed and on each change of a progress, until disposed', () => {
      const refreshListeners = new Set<() => void>();
      const progressListeners = new Set<() => void>();
      const changes = vi.fn();
      const subscription = sidebarAfterRefreshSource({
        progress: {
          progressOf,
          onDidChange: (listener) => {
            progressListeners.add(listener);
            return { dispose: () => progressListeners.delete(listener) };
          },
        },
        orgIds: () => ['org-sbx'],
        onRefreshDetected: (listener) => {
          refreshListeners.add(listener);
          return () => refreshListeners.delete(listener);
        },
      }).onDidChange(changes);

      for (const listener of refreshListeners) listener();
      for (const listener of progressListeners) listener();
      expect(changes).toHaveBeenCalledTimes(2);

      subscription.dispose();
      expect(refreshListeners.size).toBe(0);
      expect(progressListeners.size).toBe(0);
    });

    it('says a change on each refresh noticed when the progress cannot tell its own changes', () => {
      const refreshListeners = new Set<() => void>();
      const changes = vi.fn();
      const subscription = sidebarAfterRefreshSource({
        progress: { progressOf },
        orgIds: () => ['org-sbx'],
        onRefreshDetected: (listener) => {
          refreshListeners.add(listener);
          return () => refreshListeners.delete(listener);
        },
      }).onDidChange(changes);

      for (const listener of refreshListeners) listener();
      expect(changes).toHaveBeenCalledTimes(1);
      subscription.dispose();
      expect(refreshListeners.size).toBe(0);
    });
  });

  describe('the language the sidebar asks for', () => {
    it('answers with the namespaces the sidebar renders, not the whole catalogue', async () => {
      const root = await mkdtemp(join(tmpdir(), 'sidebar-locale-'));
      try {
        await mkdir(join(root, 'webview-dist', 'locales'), { recursive: true });
        const catalogue = {
          sidePanel: { noOrg: 'Aucune org connectée' },
          nav: { seed: 'Seed' },
          common: { dateUnknown: 'Date inconnue' },
          errorBoundary: { title: 'Un problème est survenu' },
          home: { opStatus: { success: 'Réussi' } },
          forge: { title: 'Forge', huge: 'x'.repeat(10_000) },
          onboarding: { welcome: 'Bienvenue' },
        };
        // English holds the keys of every language: the same ones here.
        await writeFile(
          join(root, 'webview-dist', 'locales', 'en.json'),
          JSON.stringify(catalogue),
        );
        await writeFile(
          join(root, 'webview-dist', 'locales', 'fr.json'),
          JSON.stringify(packCatalogue(catalogue, catalogue)),
        );
        const located = new SidebarViewProvider(
          { fsPath: root, toString: () => root } as unknown as vscode.Uri,
          uriJoinPath,
          executeCommand,
        );
        located.resolveWebviewView(mockWebviewView as never, {} as never, {} as never);

        messageHandler!({ payload: { type: 'i18n:locale', id: 'req-1', payload: { lng: 'fr' } } });

        await vi.waitFor(() => expect(mockWebview.postMessage).toHaveBeenCalled());
        const answer = vi.mocked(mockWebview.postMessage as (m: unknown) => void).mock
          .calls[0][0] as {
          type: string;
          correlationId: string;
          payload: { lng: string; bundle: Record<string, unknown> };
        };
        expect(answer.type).toBe('i18n:locale:response');
        expect(answer.correlationId).toBe('req-1');
        expect(answer.payload.lng).toBe('fr');
        expect(Object.keys(answer.payload.bundle).sort()).toEqual([
          'common',
          'errorBoundary',
          'home',
          'nav',
          'sidePanel',
        ]);
        expect(answer.payload.bundle.sidePanel).toEqual({ noOrg: 'Aucune org connectée' });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
