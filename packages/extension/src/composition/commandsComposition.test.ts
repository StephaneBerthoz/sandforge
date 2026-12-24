import { describe, it, expect, vi, beforeEach } from 'vitest';

const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('vscode', () => ({
  commands: {
    registerCommand: vi.fn((command: string, callback: (...args: unknown[]) => unknown) => {
      registeredCommands.set(command, callback);
      return { dispose: vi.fn() };
    }),
  },
}));

import { registerModuleCommands } from './commandsComposition';
import type { ModuleCommandsDeps } from './commandsComposition';
import { MODULE_COMMANDS } from './moduleCommands';

/**
 * Fake webview panel with capturable `onDidReceiveMessage` / `onDidDispose`
 * listeners. Disposing the returned handles detaches the listeners (same
 * semantics as a real VS Code disposable) so one-shot behavior can be
 * asserted.
 */
function createFakePanel() {
  let listener: ((msg: unknown) => void) | undefined;
  let disposeListener: (() => void) | undefined;
  const listenerDisposable = {
    dispose: vi.fn(() => {
      listener = undefined;
    }),
  };
  const onDidReceiveMessage = vi.fn((cb: (msg: unknown) => void) => {
    listener = cb;
    return listenerDisposable;
  });
  const onDidDispose = vi.fn((cb: () => void) => {
    disposeListener = cb;
    return { dispose: vi.fn() };
  });
  return {
    webview: { postMessage: vi.fn(), onDidReceiveMessage },
    onDidDispose,
    reveal: vi.fn(),
    dispose: vi.fn(),
    listenerDisposable,
    fireIncomingMessage: (msg: unknown): void => listener?.(msg),
    fireDispose: (): void => disposeListener?.(),
  };
}

function createDeps(options: {
  panelAlreadyOpen: boolean;
  /** The open panel's page was released while hidden (Help, Reports). */
  released?: boolean;
  /** The open panel's page went to Settings or Organizations. */
  awayToSetUp?: boolean;
  /** No version recorded yet: the extension has never run in this profile. */
  firstLaunch?: boolean;
  shouldShowWhatsNew?: boolean;
  whatsNewWanted?: boolean;
  /** The version recorded as last seen, before this one. */
  lastSeen?: string;
}) {
  const panel = createFakePanel();
  const panelManager = {
    hasPanel: vi.fn(() => options.panelAlreadyOpen),
    isLive: vi.fn(() => options.panelAlreadyOpen && options.released !== true),
    isAwayToSetUp: vi.fn(() => options.awayToSetUp ?? false),
    openPanel: vi.fn(() => panel),
    postToAllPanels: vi.fn(),
  };
  const onboardingService = {
    isFirstLaunch: vi.fn(() => options.firstLaunch ?? false),
    shouldShowWhatsNew: vi.fn(() => options.shouldShowWhatsNew ?? false),
    lastSeenVersion: vi.fn(() => options.lastSeen),
    markVersionSeen: vi.fn().mockResolvedValue(undefined),
  };
  const context = {
    extension: { packageJSON: { version: '2.0.0' } },
    subscriptions: [] as unknown[],
  };
  const deps = {
    context,
    panelManager,
    orgRegistry: { loadAll: vi.fn() },
    orgManager: { getAllOrgs: vi.fn(() => []) },
    stateSync: { updateState: vi.fn() },
    onboardingService,
    ...(options.whatsNewWanted !== undefined
      ? { whatsNewWanted: () => options.whatsNewWanted }
      : {}),
  } as unknown as ModuleCommandsDeps;
  return { deps, panel, panelManager, onboardingService, context };
}

/** What a panel's page sends once React has mounted it: its route, enveloped. */
const PAGE_MOUNTED = {
  protocolVersion: 1,
  payload: {
    type: 'panel:route',
    id: 'route-1',
    timestamp: 0,
    payload: { moduleId: 'home', route: 'home', overlay: false },
  },
};

/** The language request a page sends while its bundle loads, before React renders. */
const LANGUAGE_REQUEST = {
  protocolVersion: 1,
  payload: { type: 'i18n:locale', id: 'locale-1', timestamp: 0, payload: { lng: 'fr' } },
};

function invokeFirstModuleCommand(): void {
  const callback = registeredCommands.get(MODULE_COMMANDS[0].command);
  expect(callback).toBeDefined();
  callback?.();
}

describe("commandsComposition What's New delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registeredCommands.clear();
  });

  it('shows no welcome wizard on a first launch, and records the version for the next upgrade', () => {
    const { deps, panel, onboardingService } = createDeps({
      panelAlreadyOpen: false,
      firstLaunch: true,
    });
    registerModuleCommands(deps);

    invokeFirstModuleCommand();
    panel.fireIncomingMessage(PAGE_MOUNTED);

    // The walkthrough VS Code opens on install is the first-run script: the
    // wizard covered the page it had sent the user to, every session.
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(panel.webview.onDidReceiveMessage).not.toHaveBeenCalled();
    expect(onboardingService.markVersionSeen).toHaveBeenCalledWith('2.0.0');
  });

  it('shows no welcome wizard on a panel brought back, nothing to tell', () => {
    const { deps, panel } = createDeps({
      panelAlreadyOpen: true,
    });
    registerModuleCommands(deps);

    invokeFirstModuleCommand();

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
  });

  it("new panel: neither posts What's New nor marks the version seen before the page has mounted", () => {
    const { deps, panel, onboardingService, context } = createDeps({
      panelAlreadyOpen: false,
      shouldShowWhatsNew: true,
    });
    registerModuleCommands(deps);

    invokeFirstModuleCommand();

    // Posting now would race the bundle parse and lose the message.
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(onboardingService.markVersionSeen).not.toHaveBeenCalled();
    // A readiness listener is armed instead, and tracked for cleanup.
    expect(panel.webview.onDidReceiveMessage).toHaveBeenCalledTimes(1);
    expect(context.subscriptions).toContain(panel.listenerDisposable);
  });

  it("new panel: posts What's New exactly once when the page says it has mounted, then marks the version seen", () => {
    const { deps, panel, onboardingService } = createDeps({
      panelAlreadyOpen: false,
      shouldShowWhatsNew: true,
    });
    registerModuleCommands(deps);
    invokeFirstModuleCommand();

    panel.fireIncomingMessage(PAGE_MOUNTED);

    // Targeted to the triggering panel — not broadcast to every open panel.
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    const posted = panel.webview.postMessage.mock.calls[0][0] as { type: string };
    expect(posted.type).toBe('whats-new:show');
    // markVersionSeen only fires once the message can actually be received —
    // before the fix it ran immediately, so a lost message was still recorded
    // as shown and the panel never appeared.
    expect(onboardingService.markVersionSeen).toHaveBeenCalledTimes(1);
    expect(onboardingService.markVersionSeen).toHaveBeenCalledWith('2.0.0');

    // One-shot: the listener disposed itself, so later messages do not re-post.
    expect(panel.listenerDisposable.dispose).toHaveBeenCalledTimes(1);
    panel.fireIncomingMessage(PAGE_MOUNTED);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(onboardingService.markVersionSeen).toHaveBeenCalledTimes(1);
  });

  it('new panel: closing the panel before its page has mounted disposes the readiness listener', () => {
    const { deps, panel, onboardingService } = createDeps({
      panelAlreadyOpen: false,
      shouldShowWhatsNew: true,
    });
    registerModuleCommands(deps);
    invokeFirstModuleCommand();

    panel.fireDispose();

    expect(panel.listenerDisposable.dispose).toHaveBeenCalledTimes(1);
    // And no message was ever posted nor marked seen.
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(onboardingService.markVersionSeen).not.toHaveBeenCalled();
  });

  it('reveal (panel already open): posts immediately without arming a listener', () => {
    const { deps, panel, onboardingService } = createDeps({
      panelAlreadyOpen: true,
      shouldShowWhatsNew: true,
    });
    registerModuleCommands(deps);

    invokeFirstModuleCommand();

    // Live panel: the bundle is already loaded, so no wait is needed.
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    const posted = panel.webview.postMessage.mock.calls[0][0] as {
      type: string;
      payload: { version: string };
    };
    expect(posted.type).toBe('whats-new:show');
    expect(posted.payload.version).toBe('2.0.0');
    expect(onboardingService.markVersionSeen).toHaveBeenCalledTimes(1);
    expect(onboardingService.markVersionSeen).toHaveBeenCalledWith('2.0.0');
    expect(panel.webview.onDidReceiveMessage).not.toHaveBeenCalled();
  });

  it("released page: waits for the page rebuilt as the panel is shown before posting What's New", () => {
    // Posted at once, as to a live page, it reached the empty page the panel
    // holds while hidden, and the version was recorded as seen.
    const { deps, panel, onboardingService } = createDeps({
      panelAlreadyOpen: true,
      released: true,
      shouldShowWhatsNew: true,
    });
    registerModuleCommands(deps);

    invokeFirstModuleCommand();
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(onboardingService.markVersionSeen).not.toHaveBeenCalled();

    panel.fireIncomingMessage(PAGE_MOUNTED);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(onboardingService.markVersionSeen).toHaveBeenCalledWith('2.0.0');
  });

  it("tells What's New the version last seen, so an upgrade that skipped releases lists them all", () => {
    // The panel listed the new version's highlights alone: going from 1.68 to
    // 1.70 never showed 1.69.
    const { deps, panel } = createDeps({
      panelAlreadyOpen: true,
      shouldShowWhatsNew: true,
      lastSeen: '1.68.0',
    });
    registerModuleCommands(deps);

    invokeFirstModuleCommand();

    const posted = panel.webview.postMessage.mock.calls[0][0] as {
      payload: { version: string; since?: string };
    };
    expect(posted.payload).toEqual({ version: '2.0.0', since: '1.68.0' });
  });

  it("turned off in the settings: shows no What's New, and records the upgrade as seen", () => {
    const { deps, panel, onboardingService } = createDeps({
      panelAlreadyOpen: true,
      shouldShowWhatsNew: true,
      whatsNewWanted: false,
    });
    registerModuleCommands(deps);

    invokeFirstModuleCommand();

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(onboardingService.markVersionSeen).toHaveBeenCalledWith('2.0.0');
  });

  it('hands a new Organizations panel the import it was opened for, once its bundle is up', () => {
    const { deps, panel } = createDeps({ panelAlreadyOpen: false });
    registerModuleCommands(deps);
    const openOrgs = registeredCommands.get('sandforge.openOrgs');

    openOrgs?.({ orgAction: 'import-cli' });
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    panel.fireIncomingMessage(PAGE_MOUNTED);

    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panel.webview.postMessage.mock.calls[0][0]).toMatchObject({
      type: 'navigation:intent',
      payload: { route: 'orgs', orgAction: 'import-cli' },
    });
  });

  it("new panel on an editor in another language: the language request sent before React renders posts neither the import nor What's New", () => {
    const { deps, panel, onboardingService } = createDeps({
      panelAlreadyOpen: false,
      shouldShowWhatsNew: true,
    });
    registerModuleCommands(deps);
    const openOrgs = registeredCommands.get('sandforge.openOrgs');

    openOrgs?.({ orgAction: 'import-cli' });
    // Posted on this message, both reached a page whose bridge had no listener
    // for them yet: Organizations opened without starting the import, and the
    // version was recorded as seen with What's New never shown.
    panel.fireIncomingMessage(LANGUAGE_REQUEST);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(onboardingService.markVersionSeen).not.toHaveBeenCalled();
    expect(panel.listenerDisposable.dispose).not.toHaveBeenCalled();

    panel.fireIncomingMessage(PAGE_MOUNTED);
    const types = panel.webview.postMessage.mock.calls.map(
      (call) => (call[0] as { type: string }).type,
    );
    expect(types).toEqual(['navigation:intent', 'whats-new:show']);
    expect(onboardingService.markVersionSeen).toHaveBeenCalledTimes(1);
  });

  it('new panel: a message that is not an envelope, or an envelope of another type, is not taken for the page mounting', () => {
    const { deps, panel } = createDeps({ panelAlreadyOpen: false });
    registerModuleCommands(deps);
    const openOrgs = registeredCommands.get('sandforge.openOrgs');

    openOrgs?.({ orgAction: 'login-web' });
    panel.fireIncomingMessage({ type: 'panel:route' });
    panel.fireIncomingMessage(null);
    panel.fireIncomingMessage({ protocolVersion: 1, payload: { type: 'org:list', id: 'x' } });
    expect(panel.webview.postMessage).not.toHaveBeenCalled();

    panel.fireIncomingMessage(PAGE_MOUNTED);
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
  });

  it('hands an open panel its intent at once, and every later command its own', () => {
    const { deps, panel } = createDeps({ panelAlreadyOpen: true });
    registerModuleCommands(deps);
    const openOrgs = registeredCommands.get('sandforge.openOrgs');

    openOrgs?.({ orgAction: 'login-web' });
    openOrgs?.({ orgAction: 'import-cli' });

    const posted = panel.webview.postMessage.mock.calls.map(
      (call) => (call[0] as { payload: { orgAction: string } }).payload.orgAction,
    );
    expect(posted).toEqual(['login-web', 'import-cli']);
  });

  it('brings an open panel back from Settings or Organizations, with nothing to start', () => {
    // The assistant's "Open AI settings" shows Settings in its own tab: once
    // the key was saved there, neither the command nor the launcher led back.
    const { deps, panel, panelManager } = createDeps({ panelAlreadyOpen: true, awayToSetUp: true });
    registerModuleCommands(deps);

    registeredCommands.get('sandforge.openAI')?.();

    expect(panelManager.isAwayToSetUp).toHaveBeenCalledWith('ai');
    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panel.webview.postMessage.mock.calls[0][0]).toMatchObject({
      type: 'navigation:intent',
      payload: { route: 'ai' },
    });
    expect(
      Object.keys((panel.webview.postMessage.mock.calls[0][0] as { payload: object }).payload),
    ).toEqual(['route']);
  });

  it('a start named with the command takes the place of the way back', () => {
    const { deps, panel } = createDeps({ panelAlreadyOpen: true, awayToSetUp: true });
    registerModuleCommands(deps);

    registeredCommands.get('sandforge.openSeed')?.({ seedSection: 'scenario' });

    expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panel.webview.postMessage.mock.calls[0][0]).toMatchObject({
      payload: { route: 'seed', seedSection: 'scenario' },
    });
  });

  it('sends a panel being built nowhere: it opens on its own page', () => {
    const { deps, panel } = createDeps({ panelAlreadyOpen: false, awayToSetUp: true });
    registerModuleCommands(deps);

    registeredCommands.get('sandforge.openAI')?.();
    panel.fireIncomingMessage(PAGE_MOUNTED);

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
  });

  it('hands nothing for an argument the intent schema refuses', () => {
    const { deps, panel } = createDeps({ panelAlreadyOpen: true });
    registerModuleCommands(deps);

    registeredCommands.get('sandforge.openOrgs')?.({ orgAction: 'wipe' });

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
  });

  it('arms nothing and marks nothing when there is no upgrade to tell of', () => {
    const { deps, panel, onboardingService } = createDeps({
      panelAlreadyOpen: false,
      shouldShowWhatsNew: false,
    });
    registerModuleCommands(deps);

    invokeFirstModuleCommand();

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(onboardingService.markVersionSeen).not.toHaveBeenCalled();
    expect(panel.webview.onDidReceiveMessage).not.toHaveBeenCalled();
  });
});
