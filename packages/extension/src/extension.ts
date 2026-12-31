import * as vscode from 'vscode';
import {
  editorLinkBase,
  isDevelopmentOrg,
  orgDisplayName,
  type OrgStatus,
} from '@sandforge/shared';
import * as fs from 'fs/promises';
import { readFileSync } from 'fs';
import { MessageBroker } from './bridge/MessageBroker';
import type { FixSuggestion } from './bridge/MessageBroker';
import { MessageRouter } from './bridge/MessageRouter';
import { WebviewStateSync } from './bridge/WebviewStateSync';
import { ExtensionHandlers } from './bridge/ExtensionHandlers';
import { StatusBarProvider } from './providers/StatusBarProvider';
import { WebviewPanelManager } from './providers/WebviewPanelManager';
import type { UriJoinPath } from './providers/WebviewPanelManager';
import { SidebarViewProvider, sidebarAfterRefreshSource } from './providers/SidebarViewProvider';
import { installSchemeOf, readConfiguredLanguage } from './providers/webviewHtml';
import { postGrappeEvent, readGrappeConfig } from './bridge/handlers/HandlerTypes';
import { PipelineMarketplace } from './modules/automation/PipelineMarketplace';
import { LiveOperationTracker } from './modules/monitor/LiveOperationTracker';
import { noteOrgsUnder, noteRunsAs } from './modules/forge/storageWritten';
import { sayUnreadThrough } from './core/storage/unreadKept';
import { BackupRecordStore, nodeBackupFiles } from './modules/dataops/BackupRecordStore';
import {
  createdCount,
  nodeSyncRunCreations,
  type SyncRunKept,
} from './modules/sync/SyncRunCreations';
import { nodeSeedRunCreations } from './modules/seed/SeedRunCreations';
import { droppedOf, panelCleanupLine } from './modules/seed/seedRunsDropped';
import { createServices } from './services.js';
import type { Services } from './services.js';
import { logger } from './logger.js';
import { createCoreComposition } from './composition/coreComposition';
import {
  checkpointFileDialogs,
  confirmRemovalLeavingUndeletable,
  confirmRestoreIntoReplacedOrg,
  createBackgroundComposition,
  migrationExportPicker,
  startOfflineProbing,
  wireBackgroundNotifications,
  wireOfflineNotifications,
  wireOfflineReplay,
} from './composition/backgroundComposition';
import { dayAndTime, figure, figuresOf } from './composition/figures';
import { confirmUnreadClassification } from './composition/unreadClassificationQuestion';
import {
  initForgeComposition,
  registerForgeGraphViewListener,
} from './composition/forgeComposition';
import { initAutopilotComposition } from './composition/autopilotComposition';
import {
  createAIReinit,
  initAIComposition,
  registerAIConfigListener,
  registerTokenBudgetReset,
  wireBudgetReporting,
} from './composition/aiComposition';
import { applyLateServices, type LateServices } from './composition/lateServices';
import { registerModuleCommands } from './composition/commandsComposition';
import { registerLinkHandler } from './composition/linkHandler';
import { bringsWhatsNew, homeOnSidePanelShown, openOnStartup } from './composition/startupOpen';
import { LANDING_COMMAND } from './composition/moduleCommands';
import { panelTitleOf } from './composition/panelTitles';
import { registerFrozenSaltCommands } from './composition/frozenSaltCommands';
import { wireSandboxRefreshDetection } from './composition/sandboxRefreshComposition';
import { wirePipelineTriggers } from './composition/pipelineTriggerComposition';
import { wireHasOrgContext, wireStagingMarks } from './composition/orgContextComposition';
import { wireSessionEndedOffer } from './composition/sessionEndedComposition';
import { fileTriggerClaims } from './modules/automation/TriggerClaims';
import * as path from 'node:path';
import * as os from 'node:os';
import { ChosenOrg } from './core/connection/ChosenOrg';
import { validateOrgsOnStartup } from './core/connection/startupValidation';
import { readSfDefaultOrg } from './core/connection/sfDefaultOrg';
import { countCliOrgs, listCliOrgs } from './core/connection/sfCliOrgs';
import { markDevHubs } from './core/connection/devHubMarks';
import { readEditorProxyBy } from './core/connection/proxyFor.js';
import { extractErrorMessage } from './core/common/extractErrorMessage.js';
import { catalogueTextOf, uiLocaleOf } from './core/i18n/catalogueText.js';
import type { SupportedLocaleCode } from './core/i18n/localeBundles.js';
import { parseHttpsUrl } from './core/common/parseHttpsUrl.js';
import { formatPinoLine } from './adapters/telemetry/formatPinoLine.js';
import { withoutSecrets } from './core/common/withoutSecrets.js';

let router: MessageRouter | undefined;
let broker: MessageBroker | undefined;
let servicesRef: Services | undefined;
let handlersRef: ExtensionHandlers | undefined;
/** Forge, Autopilot and the analysis modules, wired with the first view. */
let lateCompositions: Promise<unknown> | undefined;

/** Org fields the status bar label needs (structural subset of SalesforceOrg). */
export interface StatusBarOrg {
  id: string;
  alias: string;
  username: string;
  status: OrgStatus;
}

/**
 * An org's connection status in the words of the side panel's badge. The
 * tooltip showed the stored word itself, `expired` or `error`, in English
 * whatever the editor's language.
 */
function orgStatusLabel(status: OrgStatus): string {
  switch (status) {
    case 'connected':
      return vscode.l10n.t('connected');
    case 'expired':
      return vscode.l10n.t('session expired');
    case 'error':
      return vscode.l10n.t('connection error');
    case 'refreshing':
      return vscode.l10n.t('refreshing');
  }
}

/**
 * Whether `count` takes the singular, by the plural rule of the language
 * whose bundle VS Code shows. That is the editor's display language when the
 * extension ships a bundle for it, and English otherwise: French says
 * "0 org" where English says "0 orgs", and an editor in Russian, shown the
 * English strings, must not get Russian's singular for 21.
 */
function takesSingular(count: number, displayLanguage: string | undefined): boolean {
  return new Intl.PluralRules(uiLocaleOf(undefined, displayLanguage)).select(count) === 'one';
}

/**
 * Build the status bar label, tooltip and command from the current orgs.
 *
 * Shows the alias of the org chosen when one was (sidebar `sidebar:selectOrg`
 * → `org:selected` flow), else the first connected org's, which a page opens on
 * too. The org chosen being removed since, the pages ask for one, and the count
 * stands alone here: never an org nobody chose. Exported for unit tests.
 *
 * A click opens Home, where the next step for the org is, once an org is
 * registered, and Organizations before: it opened Monitor, whose API limits
 * say nothing to someone with no org yet, nor to someone whose org is empty.
 *
 * Every word is the host bundle's, in the editor's language: the label was
 * English, with English plurals, in all six languages.
 *
 * @param orgs - All orgs known to the OrgManager.
 * @param selectedOrgId - The org chosen, registered still or not, if one was.
 * @param displayLanguage - The editor's display language (`vscode.env.language`).
 */
export function buildStatusBarLabel(
  orgs: StatusBarOrg[],
  selectedOrgId: string | undefined,
  displayLanguage: string | undefined,
): { text: string; tooltip: string; command: string } {
  const count = orgs.length;
  const singular = takesSingular(count, displayLanguage);
  const command = count > 0 ? LANDING_COMMAND : 'sandforge.openOrgs';
  const displayed =
    selectedOrgId !== undefined
      ? orgs.find((org) => org.id === selectedOrgId)
      : orgs.find((org) => org.status === 'connected');
  if (!displayed) {
    const counted = singular
      ? vscode.l10n.t('SandForge: {0} org', count)
      : vscode.l10n.t('SandForge: {0} orgs', count);
    return {
      text: `$(flame) ${counted}`,
      tooltip:
        count > 0
          ? vscode.l10n.t('SandForge — Click to open Home')
          : vscode.l10n.t('SandForge — Click to connect an org in Organizations'),
      command,
    };
  }
  const named = singular
    ? vscode.l10n.t('SandForge: {0} ({1} org)', displayed.alias, count)
    : vscode.l10n.t('SandForge: {0} ({1} orgs)', displayed.alias, count);
  return {
    text: `$(flame) ${named}`,
    tooltip: `${displayed.alias} — ${displayed.username} (${orgStatusLabel(displayed.status)})`,
    command,
  };
}

/**
 * The line a fix suggestion is shown with, in the language the panels speak.
 *
 * A suggestion of the error catalogue is said in the words the panel's hint
 * says it, read from the webview's own locale: the host's former table gave
 * other advice, in other words, under the same failure. A model answer is
 * already written in the UI language and is passed through untouched.
 * Undefined when the catalogue's text cannot be read, and nothing is shown.
 *
 * Exported for unit tests.
 *
 * @param suggestion - The suggestion the broker decided on.
 * @param localesDir - The packaged `webview-dist/locales` directory.
 * @param locale - The language the panels speak.
 */
export async function localizedFixSuggestion(
  suggestion: FixSuggestion,
  localesDir: string,
  locale: SupportedLocaleCode,
): Promise<string | undefined> {
  if (suggestion.source === 'model') return suggestion.text;
  return catalogueTextOf(localesDir, locale, suggestion.actionKey);
}

/**
 * Called when the extension is activated.
 *
 * Orchestrates the composition factories under `./composition/` (core,
 * background, forge, ai, commands) — each returns a typed deps object, this
 * function only wires them together. Handler dependencies are injected in two
 * phases (sync setters before `registerAll`, async setters after) — see the
 * late-injection contract in `./composition/lateServices.ts`.
 */
export function activate(context: vscode.ExtensionContext): void {
  // 1. Output channel
  const outputChannel = vscode.window.createOutputChannel('SandForge');
  const startTs = Date.now();
  const log = (msg: string): void => {
    outputChannel.appendLine(`[+${Date.now() - startTs}ms] ${withoutSecrets(msg)}`);
  };
  // Wire the singleton logger (used across core modules) to the same channel —
  // without this its warn/error lines are silently dropped.
  logger.init(outputChannel);
  log('SandForge is now active.');
  readEditorProxyBy(() => {
    const settings = vscode.workspace.getConfiguration();
    return settings.get<string>('http.proxySupport') === 'off'
      ? undefined
      : settings.get<string>('http.proxy');
  });
  // The runs this window notes as they begin are said to be the extension's:
  // a removal from a terminal reads neither their files nor their audit trail,
  // both in the editor's storage. Here and nowhere the command lines share.
  noteRunsAs('extension', (line) => logger.warn(line));
  sayUnreadThrough((line) => logger.warn(line));

  // 1b. Composition root — wires core adapters (telemetry, storage, fs)
  // and exposes orchestrator factories. Also kicks off SecretStorage migration.
  // Pino (telemetry logger) is routed to the OutputChannel instead of stdout,
  // each JSON record rewritten in the channel's `[time] [LEVEL] message` form.
  const services = createServices(context, {
    pinoDestination: {
      write: (chunk: string): void => {
        outputChannel.appendLine(withoutSecrets(formatPinoLine(chunk)));
      },
    },
  });
  servicesRef = services;
  log('Composition root wired.');

  // 2. Core services (config, secrets, orgs, auth, onboarding)
  const {
    configStore,
    secretVault,
    orgManager,
    orgRegistry,
    authProvider,
    sfdxBridge,
    onboardingService,
  } = createCoreComposition({ context, services });
  log('ConfigStore initialized.');

  // 3. Infrastructure services + background operation registry
  const { performanceTracker, productionGuard, offlineManager, piiDetector, backgroundRegistry } =
    createBackgroundComposition({
      configStore,
      // The name Production Guard's confirmation gives the org: never the
      // username the alias of an org that has none holds.
      orgNameOf: (orgId) => {
        const org = orgManager.getOrg(orgId);
        return org ? orgDisplayName(org) : undefined;
      },
    });
  // Enable connectivity probing so the offline queue can drain on reconnect.
  // The probe only ticks while an operation is queued or the network is down.
  // Stopped by offlineManager.dispose().
  startOfflineProbing(offlineManager);

  // 4. Standalone services
  const pipelineMarketplace = new PipelineMarketplace();
  const liveOperationTracker = new LiveOperationTracker();
  const fsReader = {
    readFile: (filePath: string) => fs.readFile(filePath, 'utf-8'),
    statSize: async (filePath: string) => (await fs.stat(filePath)).size,
    // Browse… on the Migration page picks its export.json here.
    pickExportFile: migrationExportPicker(os.homedir()),
  };

  // 5. MessageBroker + MessageRouter + WebviewStateSync
  // Telemetry adapter is injected so envelope validation failures
  // emit bridge breadcrumbs + Pino warn entries for observability.
  // Lazy i18n loading: packaged webview locale JSONs (copied from the webview
  // build output), served by the I18nHandler and read by the notification
  // of a failed operation.
  const localesDir = vscode.Uri.joinPath(context.extensionUri, 'webview-dist', 'locales').fsPath;
  broker = new MessageBroker({
    telemetry: services.telemetry,
    // A fix suggestion for a failed operation is shown here, once: posted to
    // the webviews it was repeated in every open panel.
    showFixSuggestion: (suggestion) => {
      const locale = uiLocaleOf(
        readConfiguredLanguage(configStore.getByCategory('settings')),
        vscode.env.language,
      );
      void localizedFixSuggestion(suggestion, localesDir, locale).then((line) => {
        if (line === undefined) return;
        void vscode.window.showInformationMessage(
          suggestion.source === 'model'
            ? vscode.l10n.t('SandForge: fix suggested by the AI model — {0}', line)
            : vscode.l10n.t('SandForge: suggested fix for a known Salesforce error — {0}', line),
        );
      });
    },
  });
  router = new MessageRouter(broker);
  const stateSync = new WebviewStateSync(broker);
  log('MessageBroker + Router + StateSync wired.');

  // 6. ExtensionHandlers + synchronous late services. MUST all land before
  // registerAll: setBackgroundRegistry creates the ExecutionHandler that
  // registerAll conditionally routes (see composition/lateServices.ts).
  const handlers = new ExtensionHandlers({
    log,
    broker,
    stateSync,
    orgManager,
    orgRegistry,
    configStore,
    secretVault,
    authProvider,
    sfdxBridge,
    services,
    // The workbench:reload handler needs the commands API.
    executeCommand: (cmd, ...args) => vscode.commands.executeCommand(cmd, ...args),
    // Settings' Diagnostics opens the log its errors are written to.
    showLog: () => outputChannel.show(true),
    localesDir,
    say: (text, args = {}) => vscode.l10n.t(text, figuresOf(args)),
  });
  // The runs on a sandbox refreshed since it was registered, under the id the
  // command lines read of it.
  noteOrgsUnder((orgId) => handlers.organizationIdNowOf(orgId));
  // Backup record payloads go to files under the extension's own storage
  // directory instead of globalState, which VSCode re-serializes in full on
  // every write — a single backup could put megabytes behind every unrelated
  // settings save and behind activation itself.
  const backupRecordStore = new BackupRecordStore(nodeBackupFiles(context.globalStorageUri.fsPath));
  // A run whose records are still in its org, dropped by the bound on the
  // bytes the runs' files take, is said: it left every list without a word.
  const runDropped =
    (kind: 'Sync' | 'Seed') =>
    (run: SyncRunKept): void => {
      const records = createdCount(run);
      const target = orgManager.getOrg(run.targetOrgId);
      const org = orgDisplayName(target, run.targetOrgId);
      // A Seed run is kept in the index of dropped runs: the toast gives the
      // line it makes, which lists the run's records and deletes nothing.
      const message =
        kind === 'Seed'
          ? vscode.l10n.t(
              'SandForge: the record of a Seed run started {0} in {1}, whose {2} created record(s) are still in that org, was dropped to keep the runs kept on this machine within their bound. What it left is kept without its ids: this line lists every record created there since that day, its own among them, and deletes nothing: {3}',
              dayAndTime(run.startedAt),
              org,
              figure(records),
              panelCleanupLine(droppedOf(run, new Date().toISOString()), target),
            )
          : target && !isDevelopmentOrg(target)
            ? // A cleanup is refused there, as every delete of SandForge is.
              vscode.l10n.t(
                'SandForge: the record of a {0} run started {1} in {2}, whose {3} created record(s) are still in that org, was dropped to keep the runs kept on this machine within their bound. Delete those records in the org itself: SandForge deletes nothing in a production org.',
                kind,
                dayAndTime(run.startedAt),
                org,
                figure(records),
              )
            : vscode.l10n.t(
                'SandForge: the record of a {0} run started {1} in {2}, whose {3} created record(s) are still in that org, was dropped to keep the runs kept on this machine within their bound. Delete those records with npx sandforge cleanup, or from the org.',
                kind,
                dayAndTime(run.startedAt),
                org,
                figure(records),
              );
      logger.warn(message);
      void vscode.window.showWarningMessage(message);
    };
  /** The same of an Autopilot run, whose store the handlers make. */
  const autopilotRunDropped: LateServices['autopilotRunDropped'] = (dropped) => {
    const target = orgManager.getOrg(dropped.targetOrgId);
    const message = vscode.l10n.t(
      'SandForge: the record of an Autopilot run started {0} in {1}, whose {2} created record(s) are still in that org, was dropped to keep the runs kept on this machine within their bound. What it left is kept without its ids: this line lists every record created there since that day, its own among them, and deletes nothing: {3}',
      dayAndTime(dropped.startedAt),
      orgDisplayName(target, dropped.targetOrgId),
      figure(dropped.left.reduce((sum, { count }) => sum + count, 0)),
      panelCleanupLine(dropped, target),
    );
    logger.warn(message);
    void vscode.window.showWarningMessage(message);
  };
  // What each Sync run creates, kept beside them as the run writes it.
  const syncRunCreations = nodeSyncRunCreations(
    context.globalStorageUri.fsPath,
    undefined,
    runDropped('Sync'),
  );
  // And what each Seed run created, kept beside them as the run ends.
  const seedRunCreations = nodeSeedRunCreations(
    context.globalStorageUri.fsPath,
    runDropped('Seed'),
  );

  applyLateServices(handlers, {
    infraServices: {
      performanceTracker,
      productionGuard,
      offlineManager,
      piiDetector,
      backgroundRegistry,
      // A restore into an org a refresh replaced asks first (DataOps).
      confirmRestoreIntoReplacedOrg,
      // A removal whose user may not delete some of the run's objects asks first.
      confirmRemovalLeavingUndeletable,
      // What anonymizes while its org does not say how it classifies its fields asks first.
      confirmUnreadClassification,
      // Export… and Import… on the Checkpoints page pick their file here.
      checkpointFiles: checkpointFileDialogs(
        (context.extension.packageJSON as { version?: string }).version ?? '0.0.0',
        os.homedir(),
      ),
    },
    backgroundRegistry,
    migrationFileReader: fsReader,
    pipelineMarketplace,
    liveOperationTracker,
    backupRecordStore,
    syncRunCreations,
    seedRunCreations,
    autopilotRunDropped,
  });
  // Replays operations queued on transport failure once connectivity returns
  // (the queue drains on the offline→online probe transition).
  wireOfflineReplay(offlineManager, handlers);
  // Native notifications for offline-queue lifecycle (queued / restarted /
  // dropped) — the webview has no offline channel, this is the only surface.
  wireOfflineNotifications(offlineManager);
  // A refreshed sandbox is a new org behind the same registered one. Every
  // validated connection says which org it reached, the startup check of
  // each org included, so this is wired before that check runs (step 10b).
  // Its notice names the checkpoints kept of the org the sandbox was before.
  // Its button opens Back into service on the sandbox, selected first as the
  // launcher's hero selects it: `selectOrg` is declared further down, and the
  // button is pressed long after activation has run past it.
  context.subscriptions.push(
    wireSandboxRefreshDetection(
      handlers.sandboxRefreshes,
      orgManager,
      (refresh) => handlers.checkpointsKeptBefore(refresh),
      (orgId) => {
        selectOrg(orgId);
        void vscode.commands.executeCommand('sandforge.openRecovery');
      },
    ),
  );

  // Start the sync schedule tick loop (wires SyncScheduleHandler.onExecute
  // to SyncOpsHandler.executeScheduled; idempotent, stops in deactivate()).
  // Every window runs one, over the same schedules: the claims kept in the
  // global storage, which every window of the machine reaches, make each due
  // start run once, as the pipeline triggers do.
  handlersRef = handlers;
  handlers.startSyncScheduler(
    fileTriggerClaims(path.join(context.globalStorageUri.fsPath, 'sync-schedules'), { log }),
  );

  // 7. Async compositions — their injections resolve AFTER registerAll
  // (handlers guard with NOT_INITIALIZED / AI_NOT_CONFIGURED until then —
  // contract documented in composition/lateServices.ts). They start with the
  // first SandForge view, not here: the bundle splits no code, so esbuild
  // inlines what each `import()` names, and calling them at activation
  // evaluated Forge, Frozen, Autopilot and the analysis modules in every VS
  // Code window. A view's first request comes once its bundle has loaded,
  // long after these settle.
  context.subscriptions.push(registerForgeGraphViewListener(handlers));
  // The autopilot orchestrator's grappe lifecycle events go straight to the
  // webview (they correlate to no request), so they carry their own id source
  // rather than a handler's response builder. Captured in a const because the
  // closure outlives this statement's narrowing of the module-level `broker`.
  const eventBroker = broker;
  let autopilotEventSeq = 0;
  const runAI = (): Promise<void> =>
    initAIComposition({
      services,
      secretVault,
      handlers,
      broker,
      log,
      disposables: context.subscriptions,
    });
  wireBudgetReporting(services, broker);
  // A saved key must reach the adapter even when sandforge.ai.enabled was
  // already true and writing it raises no configuration event.
  services.reinitAI = createAIReinit({ services, run: runAI, log });
  eventBroker.onFirstWebview(() => {
    // Checkpoints past their date, and the journals of rewinds that can no
    // longer be undone, go as the panels open: each is named in the log.
    void handlers.sweepCheckpoints();
    lateCompositions = Promise.allSettled([
      initForgeComposition({
        handlers,
        orgRegistry,
        orgManager,
        piiDetector,
        log,
        storagePath: context.globalStorageUri.fsPath,
      }),
      initAutopilotComposition({
        handlers,
        log,
        grappeConfig: readGrappeConfig(services),
        onGrappeEvent: (event) =>
          postGrappeEvent(
            { broker: eventBroker, nextId: () => `autopilot-grappe-${++autopilotEventSeq}` },
            event,
          ),
      }),
      runAI().catch((err) => log(`Failed to init AI: ${String(err)}`)),
    ]);
  });
  context.subscriptions.push(registerAIConfigListener({ services, run: runAI, log }));
  context.subscriptions.push(registerTokenBudgetReset({ services, log }));
  // The Frozen dataset salt, kept in secret storage, shared between teammates.
  context.subscriptions.push(...registerFrozenSaltCommands(secretVault));

  // 8. Register all message routes
  handlers.registerAll(router);

  // 9. PanelManager (creates full-editor webview panels for modules)
  const panelManager = new WebviewPanelManager(
    broker,
    (viewType, title, column, options) =>
      vscode.window.createWebviewPanel(viewType, title, column, {
        enableScripts: options.enableScripts,
        retainContextWhenHidden: options.retainContextWhenHidden,
        // The manager narrows the roots to webview-dist; it builds them with
        // vscode.Uri.joinPath, passed just below.
        localResourceRoots: options.localResourceRoots as readonly vscode.Uri[] | undefined,
      }),
    context.extensionUri,
    vscode.Uri.joinPath as UriJoinPath,
    // Same settings closure the sidebar gets (step 10) — the panel shell needs
    // it for `<html lang>` on first paint.
    () => readConfiguredLanguage(configStore.getByCategory('settings')),
    // Editor display language, for the `auto` language setting.
    () => vscode.env.language,
  );
  // The build's list of what each page needs before it paints, read once as
  // the first panel opens: its shell links those files for the webview to
  // fetch at once.
  panelManager.setFileReader((uri) => readFileSync((uri as vscode.Uri).fsPath, 'utf8'));
  // VS Code's own install link of the MCP server opens on the editor's scheme.
  panelManager.setUriScheme(installSchemeOf(vscode.env));
  // The links that open SandForge, which Seed's gallery copies.
  panelManager.setLinkBase(editorLinkBase(vscode.env.uriScheme, context.extension.id));
  // Each panel's tab is titled as the navigation names its module, in the
  // panels' language.
  panelManager.setTitleOf((moduleId, shown) =>
    panelTitleOf(
      localesDir,
      uiLocaleOf(
        readConfiguredLanguage(configStore.getByCategory('settings')),
        vscode.env.language,
      ),
      moduleId,
      shown,
    ),
  );

  // What each panel's page shows: Help and Reports are released while hidden
  // only when their page shows nothing else.
  handlers.setPanelRouteListener((message) => panelManager.notePageShown(message));
  // A page that could not load a part of itself is given its shell again.
  handlers.setPanelReloadListener((message) => panelManager.reloadPage(message));

  // 9b. Background-operation lifecycle -> stateSync + native notifications
  wireBackgroundNotifications({ backgroundRegistry, stateSync, panelManager });

  // 10. SidebarViewProvider (WebView-based sidebar navigation)
  // Pre-load orgs so they're available when sidebar mounts
  orgRegistry.loadAll();
  // Whether an org is registered, which the Get Started walkthrough's Connect
  // step completes on: set from the orgs just loaded, and on every change.
  context.subscriptions.push(
    wireHasOrgContext(orgManager, (command, ...args) =>
      vscode.commands.executeCommand(command, ...args),
    ),
  );
  // The Reconnect of an org whose session ended in the middle of an operation.
  let sessionEndedSeq = 0;
  context.subscriptions.push(
    wireSessionEndedOffer(orgManager, {
      broker,
      nextId: () => `session-ended-${++sessionEndedSeq}`,
      log,
    }),
  );
  // The sandboxes marked Staging, which the command line asks about too. Its
  // module loads only once one is marked.
  context.subscriptions.push(
    wireStagingMarks(
      orgManager,
      async (organizationId, staging) => {
        const { keepStagingMark } = await import('./modules/checkpoint/stagingMarks.js');
        await keepStagingMark(organizationId, staging);
      },
      context.globalState,
    ),
  );
  // The walkthrough's Fill step, ticked once a seed has succeeded: from this
  // machine's audit trail, read after activation, or as this window records one.
  context.subscriptions.push(handlers.wireFillStep());

  // 10a. The schedule and sandbox refresh triggers of the saved pipelines.
  // After the orgs are loaded: whether a pipeline can run depends on the orgs
  // its steps name, and the first look reports the starts missed while VS Code
  // was closed only for a pipeline that can run. Before the startup check of
  // the orgs (step 10b), which is where a refresh made while VS Code was
  // closed is noticed. Every window runs them; the windows share their claims
  // in the global storage, so a start is made once however many are open.
  context.subscriptions.push(
    wirePipelineTriggers(
      (wiring) => handlers.startPipelineTriggers(wiring),
      () => handlers.stopPipelineTriggers(),
      context.globalStorageUri.fsPath,
      log,
    ),
  );

  // Org selection tracked extension-side (sidebar `sidebar:selectOrg` event,
  // same callback that posts `org:selected` to the active panel) so the status
  // bar can show the selected org's alias, and kept with the workspace: a
  // window reloaded opens its pages on it. `refreshStatusBar` is declared at
  // step 12 — the callbacks only fire after activation completes.
  const chosenOrg = new ChosenOrg(context.workspaceState);
  if (chosenOrg.id !== undefined) stateSync.updateState({ selectedOrgId: chosenOrg.id });
  const selectOrg = (orgId: string): void => {
    chosenOrg.choose(orgId);
    tellSelection(orgId);
  };
  const tellSelection = (orgId: string): void => {
    refreshStatusBar();
    // Keep the shared state snapshot in sync so panels opened LATER hydrate
    // with the current selection instead of falling back to the first org.
    stateSync.updateState({ selectedOrgId: orgId });
    // Broadcast is intended: every PanelApp is an isolated webview document
    // with its own zustand store — without it, other panels keep the old org.
    panelManager.postToAllPanels({
      type: 'org:selected',
      id: `org-sel-${Date.now()}`,
      timestamp: Date.now(),
      payload: { orgId },
    });
  };

  // Panel org pickers post `org:select` through the broker — the OrgHandler
  // replays the selection through this same closure (late injection: the
  // handlers were constructed at step 6, before selectOrg exists).
  handlers.setOrgSelectionCallback(selectOrg);

  const sidebarProvider = new SidebarViewProvider(
    context.extensionUri,
    vscode.Uri.joinPath,
    vscode.commands.executeCommand,
    () => orgManager.getAllOrgs() as unknown as Record<string, unknown>[],
    selectOrg,
    // Outbound-only broker registration (step 5) so operation lifecycle
    // broadcasts reach the sidebar's Running / Last operation blocks.
    broker,
    // Lets the sidebar sync its UI language on mount (sidebar:requestSettings).
    () => configStore.getByCategory('settings'),
    // Lets a re-resolved sidebar restore the current selection.
    () => chosenOrg.id,
    // `<html lang>` on the sidebar shell — same closure the panels get.
    () => readConfiguredLanguage(configStore.getByCategory('settings')),
    () => vscode.env.language,
    // Read from the CLI's own files, no process started: the launcher asks
    // only while no org is registered.
    () => countCliOrgs(os.homedir()),
    // The line under Checkpoints, read from this machine's store by the
    // Checkpoints handler, whose modules load on its first request: the
    // sweep the first view starts (step 7) loads them as well.
    (orgId) => handlers.latestCheckpointOf(orgId),
    // The launcher's hero after a refresh: each refreshed sandbox not yet back
    // into service, told again as a refresh is noticed or a step changes.
    sidebarAfterRefreshSource({
      progress: handlers.recoveryProgress,
      orgIds: () => orgManager.getAllOrgs().map((org) => org.id),
      onRefreshDetected: (listener) => handlers.sandboxRefreshes.onRefreshDetected(listener),
    }),
    // A click on SandForge's icon opens Home beside the launcher; the side
    // panel VS Code restores with the window does not.
    homeOnSidePanelShown({
      now: () => Date.now(),
      executeCommand: (command) => vscode.commands.executeCommand(command),
      log,
    }),
    // The Activity line once no run is in flight: the last run that wrote to
    // the org selected, from this machine's audit trail, whichever surface started it.
    (orgId) => handlers.lastRunOf(orgId),
    // "New in your CLI": the orgs of the CLI, read from its files without a
    // process, and the import of the one clicked, alone.
    {
      list: () => listCliOrgs(os.homedir()),
      importOne: (username) => handlers.importCliOrg(username),
    },
  );
  sidebarProvider.setUriScheme(installSchemeOf(vscode.env));
  const sidebarRegistration = vscode.window.registerWebviewViewProvider(
    SidebarViewProvider.viewType,
    sidebarProvider,
  );
  // A checkpoint taken, changed or deleted in this window shows in the line at
  // once, not when what was read of it runs out.
  const unsubCheckpointsChanged = handlers.onCheckpointsChanged(() =>
    sidebarProvider.checkpointsChanged(),
  );

  // 10b. Proactive org validation — refresh expired tokens once per window so
  // the first operation does not hit an auth wall mid-run. Background-only,
  // per-org isolated, gated by sandforge.orgs.validateOnStartup. With the
  // first SandForge view rather than at activation: each org costs jsforce,
  // an identity call and, for a refused token, an `sf org display`, which
  // every window opened without SandForge paid for nothing.
  if (services.getSandforgeSetting('orgs.validateOnStartup', true)) {
    eventBroker.onFirstWebview(() => {
      void validateOrgsOnStartup({ orgManager, orgRegistry, log }).catch((err: unknown) => {
        log(`[startup] Org validation crashed: ${extractErrorMessage(err)}`);
      });
    });
  }

  // Which of the registered orgs are Dev Hubs, read from the CLI's files
  // without a process: one registered by an earlier version is not marked.
  eventBroker.onFirstWebview(() => {
    void markDevHubs({
      orgManager,
      orgRegistry,
      listCliOrgs: () => listCliOrgs(os.homedir()),
    }).catch((err: unknown) => {
      log(`[startup] Dev Hubs not read: ${extractErrorMessage(err)}`);
    });
  });

  // 10c. Adopt the sf CLI's default org — the CLI already knows which org
  // this workspace targets, so SandForge shouldn't start on a blank or stale
  // pick. The org chosen in this workspace comes first, while it is
  // registered. Read from the CLI's configuration files, which takes no
  // process, and only when there is a registered org it could name. Runs in
  // the background; never blocks activation.
  if (orgManager.getAllOrgs().length > 0) {
    void readSfDefaultOrg({
      folders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      homeDir: os.homedir(),
      env: process.env,
    }).then((defaultName) => {
      if (!defaultName || (chosenOrg.id !== undefined && orgManager.getOrg(chosenOrg.id))) return;
      const match = orgManager
        .getAllOrgs()
        .find((o) => o.alias === defaultName || o.username === defaultName);
      if (match) {
        log(`[startup] Adopting CLI default org: ${match.alias}`);
        chosenOrg.follow(match.id);
        tellSelection(match.id);
      }
    });
  }

  // Opens an org's instance URL in the system browser. The launcher dropdown
  // passes the org id (the sidebar relays `sidebar:openOrgInBrowser`); from
  // the Command Palette no id comes in, so the user picks the org here.
  const openOrgInBrowserCommand = vscode.commands.registerCommand(
    'sandforge.openOrgInBrowser',
    async (orgId?: string) => {
      let org = typeof orgId === 'string' ? orgManager.getOrg(orgId) : undefined;
      if (!org) {
        const orgs = orgManager.getAllOrgs();
        if (orgs.length === 0) {
          void vscode.window.showInformationMessage(
            vscode.l10n.t(
              'SandForge: no org is registered yet — connect one from the Organizations page first.',
            ),
          );
          return;
        }
        const picked = await vscode.window.showQuickPick(
          orgs.map((candidate) => ({
            label: candidate.alias,
            description: candidate.username,
            orgId: candidate.id,
          })),
          { placeHolder: vscode.l10n.t('Select the org to open in the browser') },
        );
        org = picked ? orgManager.getOrg(picked.orgId) : undefined;
        if (!org) {
          return;
        }
      }
      // instanceUrl comes from stored org state, which is hand-editable and
      // also populated by an sfdx import, and `Uri.parse` accepts `javascript:`
      // and `file:` without throwing. The HTTPS gate every path from org state
      // to the browser shares refuses them (see parseHttpsUrl).
      const parsed = parseHttpsUrl(org.instanceUrl);
      if (!parsed.ok && parsed.reason === 'invalid') {
        void vscode.window.showErrorMessage(
          vscode.l10n.t(
            'SandForge: cannot open "{0}" — invalid instance URL: {1}',
            org.alias,
            org.instanceUrl,
          ),
        );
        return;
      }
      if (!parsed.ok) {
        void vscode.window.showErrorMessage(
          vscode.l10n.t(
            'SandForge: refusing to open "{0}" — instance URL must use HTTPS, got "{1}".',
            org.alias,
            parsed.protocol,
          ),
        );
        return;
      }
      // Open the URL that passed the gate, parsed strictly — not the raw
      // stored string, which `Uri.parse` would read leniently again.
      void vscode.env.openExternal(vscode.Uri.parse(parsed.url.toString(), true));
    },
  );

  // 11. Module commands (sandforge.open*) + the cheers easter egg
  registerModuleCommands({
    context,
    panelManager,
    orgRegistry,
    orgManager,
    stateSync,
    onboardingService,
    whatsNewWanted: () =>
      vscode.workspace.getConfiguration('sandforge').get<boolean>('showWhatsNew', true),
  });

  // 11b. The links of a guide, a post or the site that open a page: after the
  // commands they run, since VS Code hands over at once the link it started
  // SandForge for.
  context.subscriptions.push(registerLinkHandler(log));

  // 12. StatusBar — org count + selected (or first connected) org alias
  const statusBar = new StatusBarProvider((alignment, priority) =>
    vscode.window.createStatusBarItem(alignment, priority),
  );
  const refreshStatusBar = (): void => {
    const label = buildStatusBarLabel(orgManager.getAllOrgs(), chosenOrg.id, vscode.env.language);
    statusBar.setItem({
      id: 'sandforge.status',
      text: label.text,
      tooltip: label.tooltip,
      command: label.command,
      priority: 200,
    });
  };
  refreshStatusBar();

  // 13. Org changes -> stateSync + statusBar
  const unsubOrgChange = orgManager.onOrgChange(() => {
    const orgs = orgManager.getAllOrgs();
    // With no org left, the choice starts over: the next one is a first one.
    if (orgs.length === 0) chosenOrg.forget();
    stateSync.updateState({
      orgs: orgs as unknown as Record<string, unknown>[],
      ...(orgs.length === 0 ? { selectedOrgId: null } : {}),
    });
    // Recomputes alias (selection may have been removed/renamed) and tooltip
    // (connection status changes surface via statusChanged events).
    refreshStatusBar();
    // Push updated org list to an open sidebar, with the current selection, so
    // a sidebar that has none yet picks it up from the same message.
    sidebarProvider.postMessage({
      type: 'org:list:response',
      payload: {
        orgs: orgs as unknown as Record<string, unknown>[],
        selectedOrgId: chosenOrg.id,
      },
    });
  });

  context.subscriptions.push(
    outputChannel,
    sidebarRegistration,
    // Releases the provider's internal onDidReceiveMessage subscription.
    sidebarProvider,
    openOrgInBrowserCommand,
    statusBar,
    panelManager,
    stateSync,
    // Aborts operations still running, so a sync or seed stops writing when
    // the extension goes away.
    { dispose: () => backgroundRegistry.dispose() },
    { dispose: unsubOrgChange },
    { dispose: unsubCheckpointsChanged },
    { dispose: () => orgManager.dispose() },
    { dispose: () => offlineManager.dispose() },
    { dispose: () => liveOperationTracker.dispose() },
    { dispose: () => performanceTracker.dispose() },
  );

  // 14. The side panel and Home, shown as a window starts after an update,
  // once every command above is registered; the side panel alone after install.
  const runningVersion = (context.extension.packageJSON as { version?: string }).version ?? '0.0.0';
  void openOnStartup({
    whatsNewWanted: () =>
      vscode.workspace.getConfiguration('sandforge').get<boolean>('showWhatsNew', true),
    isFirstLaunch: () => onboardingService.isFirstLaunch(),
    isUpdate: () => bringsWhatsNew(onboardingService.lastSeenVersion(), runningVersion),
    executeCommand: (command) => vscode.commands.executeCommand(command),
    log,
  });
}

/**
 * Called when the extension is deactivated.
 * Stops the sign-ins still waiting, cleans up router, broker, memoised AI
 * adapters, and flushes telemetry.
 */
export async function deactivate(): Promise<void> {
  // First, before anything is waited for: the `sf` of a browser sign-in runs
  // in a process group of its own, which outlives a host ended meanwhile.
  handlersRef?.stopSignIns();
  // The modules the first view wires, through dynamic imports, finish before
  // the handlers they are injected into are let go: one still loading went on
  // to wire, and log, into an extension already torn down.
  await lateCompositions;
  lateCompositions = undefined;
  router?.dispose();
  broker?.dispose();
  router = undefined;
  broker = undefined;
  // Drop memoised AI adapters (they hold SDK clients and in-flight requests).
  servicesRef?.aiClient.invalidate();
  // Flush pending telemetry events before the host tears us down.
  await servicesRef?.telemetry.flush();
  servicesRef = undefined;
  handlersRef?.stopSyncScheduler();
  handlersRef?.stopLiveOperationsPush();
  await handlersRef?.stopRealtime();
  handlersRef?.stopPipelineTriggers();
  handlersRef = undefined;
  // Infrastructure services with dispose methods are cleaned up via context.subscriptions
}
