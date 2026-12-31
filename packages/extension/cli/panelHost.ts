/**
 * The extension host a panel talks to, stood up without the editor.
 *
 * The backup runner builds its one handler by hand and chooses what it
 * receives. That is enough for a handler that holds its whole flow, but a
 * runner that wires its own pieces tests its own wiring: a handler that reads
 * a dependency the runner never thought to give it looks broken, and one that
 * reads a dependency the extension never gives it looks fine. Compare,
 * Monitor and Automation are driven through what the extension builds instead:
 * `ExtensionHandlers` constructs the handlers and the deps they share,
 * `registerAll` routes them, the `MessageBroker` checks each request's
 * envelope as it does for a webview, and orgs go through the product's own
 * registry.
 *
 * Forge, whose composition and Production Guard read the editor's API, is
 * hosted beside it (`forgeHost.ts`), through the same host.
 *
 * The stand-ins are only what VS Code hands over at activation: the memento
 * behind the ConfigStore (a JSON file, see `fileConfigStore`), the
 * SecretStorage behind the vault (memory, so a token never reaches the disk),
 * the Services bundle `createServices` builds from the VS Code API (only the
 * members these handlers read), and the webview at the far end of the broker.
 *
 * A request leaves the way the panel's hooks send one — built by the
 * webview's rules, enveloped, posted into the broker — and is answered the way
 * they take one: the first message of the response type, of an error channel,
 * or a bridge refusal, that carries the request's id. Anything else is not the
 * panel's answer, however plausible it looks.
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { BaseMessage, SalesforceOrg } from '@sandforge/shared';
import { PROTOCOL_VERSION, SF_LIMITS, orgRegistrationOf, orgTypeOf } from '@sandforge/shared';
import { loadOrg, takeLoadingRequests } from './sfSession.js';
import { readOrgRecord } from './targetKind.js';
import type { SfOrg } from './sfSession.js';
import { fileConfigStore } from './fileConfigStore.js';
import { saltSecretKept } from './keptSalt.js';
import { ExtensionHandlers } from '../src/bridge/ExtensionHandlers.js';
import { MessageBroker } from '../src/bridge/MessageBroker.js';
import { MessageRouter } from '../src/bridge/MessageRouter.js';
import { WebviewStateSync } from '../src/bridge/WebviewStateSync.js';
import { SecretVault } from '../src/core/storage/SecretVault.js';
import { OrgManager } from '../src/core/connection/OrgManager.js';
import { OrgRegistry } from '../src/core/connection/OrgRegistry.js';
import { AuthProvider } from '../src/core/connection/AuthProvider.js';
import type { OrgIdentity } from '../src/core/connection/AuthProvider.js';
import { connectionCheckRequests } from '../src/core/connection/connectionChecks.js';
import { renewSessionsFrom } from '../src/core/connection/ConnectionHelper.js';
import { SfdxBridge } from '../src/core/connection/SfdxBridge.js';
import { CompareOrchestrator } from '../src/modules/compare/CompareOrchestrator.js';
import { PipelineOrchestrator } from '../src/modules/automation/PipelineOrchestrator.js';
import { SeedOrchestrator } from '../src/modules/seed/SeedOrchestrator.js';
import { SyncOrchestrator } from '../src/modules/sync/SyncOrchestrator.js';
import { LiveOperationTracker } from '../src/modules/monitor/LiveOperationTracker.js';
import type { Services } from '../src/services.js';

/** How long the panel's hooks wait for an answer unless told otherwise. */
export const PANEL_TIMEOUT_MS = 30_000;

/** A message as the host posts it: every reply carries a payload. */
export type PostedMessage = BaseMessage & { payload?: unknown };

/** How a request ended, read as the panel's hook would read it. */
export type PanelOutcome =
  /** The response type, correlated to the request. */
  | 'answered'
  /** An error channel — the domain's, or the one its handler answers on — correlated to the request. */
  | 'failed'
  /** The broker turned the request down before any handler saw it. */
  | 'refused'
  /** Nothing correlated arrived before the host stopped waiting. */
  | 'unanswered';

/** What a request came back with. */
export interface PanelAnswer {
  outcome: PanelOutcome;
  /** The message that settled the request; absent when none did. */
  message?: PostedMessage;
  /** From the request being posted to the message that settled it. */
  elapsedMs: number;
  /**
   * Settled after the hook's own timeout. The panel would have shown its
   * timeout banner by then and dropped this answer, whatever it says.
   */
  late: boolean;
}

/** A request, as a panel hook sends it. */
export interface PanelRequest {
  type: string;
  payload?: Record<string, unknown>;
  /** The hook's `responseType`; `<type>:response` when it names none. */
  responseType?: string;
  /** The hook's `timeoutMs`; {@link PANEL_TIMEOUT_MS} when it names none. */
  timeoutMs?: number;
  /**
   * The request's id, which a handler names the operation it starts by: given,
   * a run can be stopped by it (`execution:abort`) before any of its messages
   * has come. A random one, as the webview's, when none is.
   */
  id?: string;
}

/** The host, ready to take requests. */
export interface PanelHost {
  /** Register an org the way connecting it in the extension does. */
  connect(alias: string): Promise<SalesforceOrg>;
  /**
   * The requests connecting the org, the `sf` commands that load it among
   * them, and checking the connections the handlers opened have sent since
   * the host was stood up: none is an act's own, and the org counts each
   * against its day (`connectionChecks.ts`).
   */
  connectingRequests?(): number;
  /** Send one request and wait for what would answer it. */
  request(request: PanelRequest): Promise<PanelAnswer>;
  /** Every message the host posted to the panel, in order. */
  readonly posted: readonly PostedMessage[];
}

/** What the host needs from whoever runs it. */
export interface PanelHostOptions {
  /** Where the ConfigStore file lives; what one run stores, the next reads. */
  storeDir: string;
  /** Extension log lines and flagged messages go here. */
  log: (line: string) => void;
  /**
   * How long to keep listening past the hook's timeout, so an answer that
   * comes late is seen as late rather than as none. Default five minutes.
   */
  waitMs?: number;
  /**
   * Hands the handlers the late services a module's composition builds, as
   * the extension does before it routes them (`applyLateServices`): told of
   * what the host built, before `registerAll`. Forge's host builds the
   * background composition here (see `forgeHost.ts`).
   */
  compose?: (wiring: PanelHostWiring) => void;
  /**
   * Told of each message the host posts to the panel, as it is posted: a long
   * run's progress, which the command waiting on its answer prints as it
   * comes rather than once the run has ended.
   */
  onPost?: (message: PostedMessage) => void;
  /**
   * What stands in for the window where a command line has one of its own:
   * a terminal to ask an Approval step at, the settings a file carries, a
   * line to print a notification on. Each left out keeps the host's own: no
   * one to ask, every setting at its default, the notification in the log.
   */
  services?: Partial<Pick<Services, 'askApproval' | 'getSandforgeSetting' | 'showNotification'>>;
  /**
   * Register a scratch org as the scratch org it is, as the extension does
   * once the Salesforce CLI shows it with a Dev Hub. Left out, it is
   * registered as the sandbox its Organization record says it is, as the
   * hosts that came before typed it.
   */
  typeScratchOrgs?: boolean;
}

/** What the host built, as a composition of a module is handed it: see `PanelHostOptions.compose`. */
export interface PanelHostWiring {
  handlers: ExtensionHandlers;
  configStore: ReturnType<typeof fileConfigStore>;
  orgRegistry: OrgRegistry;
  orgManager: OrgManager;
  services: Services;
  log: (line: string) => void;
}

/**
 * The org a connection registers, typed the way `OrgHandler` types it.
 *
 * The id is the org's own (`Organization.Id`), which is what every handler is
 * addressed with, and the type comes from `Organization.IsSandbox` and its
 * edition (`orgTypeOf`), never from the alias or the instance URL: a
 * sandbox's My Domain says "sandbox" only until someone renames it.
 */
export function orgFromIdentity(
  session: SfOrg,
  identity: OrgIdentity,
  options: { typeScratch?: boolean } = {},
): SalesforceOrg {
  const orgType = orgTypeOf({
    isSandbox: identity.isSandbox,
    edition: identity.orgType,
    // Its Organization record says IsSandbox true: only sf tells it from one.
    ...(options.typeScratch === true && session.scratch === true ? { isScratch: true } : {}),
  });
  const { safetyTier, color } = orgRegistrationOf(orgType);
  return {
    id: identity.orgId,
    alias: session.alias,
    username: identity.username || session.username,
    instanceUrl: session.instanceUrl,
    orgId: identity.orgId,
    orgType,
    authMethod: 'sfdx_import',
    safetyTier,
    appearance: { color, icon: 'cloud', position: 0 },
    metadata: {
      apiVersion: SF_LIMITS.DEFAULT_API_VERSION,
      edition: identity.orgType,
    },
    status: 'connected',
    lastConnected: new Date().toISOString(),
    tags: [],
  };
}

/**
 * Whether a posted message settles the request `requestId`, and how.
 *
 * The rules of the webview's `useMessageResponse`: a message answers only the
 * request whose id it carries as `correlationId`. A reply of the right type
 * for another request, or one carrying no correlation at all, answers
 * nothing — the hook would keep waiting, and so does this.
 *
 * Any error channel carrying the request's id is its failure, not only the
 * domain's. A hook names its own when its handler answers on another — the
 * clone's page listens to `seed:clone:error` — and the host, which does not
 * know the hook, took `<domain>:error` alone: a clone preview the handler had
 * refused at once waited out the timeout and was reported unanswered.
 */
export function settles(
  message: PostedMessage,
  requestId: string,
  responseType: string,
): Exclude<PanelOutcome, 'unanswered'> | undefined {
  if (message.correlationId !== requestId) return undefined;
  if (message.type === responseType) return 'answered';
  if (message.type === 'bridge:error') return 'refused';
  if (message.type.endsWith(':error')) return 'failed';
  return undefined;
}

/**
 * The line worth printing about a posted message that is not an answer: a
 * failure, a refusal, a notification. `undefined` for anything else.
 */
export function problemLine(message: PostedMessage): string | undefined {
  const payload = (message.payload ?? {}) as Record<string, unknown>;
  if (message.type.endsWith(':error') || message.type === 'operation:failed') {
    const text = payload.message ?? payload.error ?? payload.details ?? JSON.stringify(payload);
    return `! ${message.type}: ${String(text)}`;
  }
  if (message.type === 'notification') {
    return `! notification (${String(payload.level)}): ${String(payload.title)} — ${String(payload.message)}`;
  }
  return undefined;
}

/**
 * The Services bundle, cut down to what the routed handlers read.
 *
 * `createServices` builds it from the VS Code API, which is not here. The
 * compare, pipeline and seed factories are the ones it declares (a pipeline's
 * Seed step builds its orchestrator through the last: without it the step
 * failed "seedOrchestrator is not a function"); a setting reads as
 * its manifest default, which is what VS Code answers for a setting nobody
 * changed. There is no window to show a notification in, so a pipeline's
 * Notification step writes its message to the log instead.
 */
function headlessServices(
  configStore: ReturnType<typeof fileConfigStore>,
  log: (line: string) => void,
  given: PanelHostOptions['services'] = {},
): Services {
  const services: Pick<
    Services,
    | 'compareOrchestrator'
    | 'automationOrchestrator'
    | 'seedOrchestrator'
    | 'syncOrchestrator'
    | 'getSandforgeSetting'
    | 'isAIEnabled'
    | 'configStore'
    | 'showNotification'
    | 'runsFrom'
  > = {
    compareOrchestrator: (deps) => new CompareOrchestrator(deps),
    automationOrchestrator: (deps) => new PipelineOrchestrator(deps),
    seedOrchestrator: (deps) => new SeedOrchestrator(deps),
    // Every Sync run and simulation builds its engine with it: without it, a
    // Sync of the panel hosted here failed before it read anything.
    syncOrchestrator: (deps) => new SyncOrchestrator(deps),
    getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback,
    isAIEnabled: () => false,
    configStore,
    showNotification: (message) => log(`  notification: ${message}`),
    // No window here: a Notification step says it printed its message.
    runsFrom: 'commandLine',
    ...given,
  };
  return services as Services;
}

/** Stand up the host: stores, registry, broker, router and every handler. */
export function createPanelHost(options: PanelHostOptions): PanelHost {
  const { log } = options;
  const waitMs = options.waitMs ?? 5 * 60_000;
  const checkedBefore = connectionCheckRequests();
  // What the `sf` commands that loaded each org connected sent it.
  let sentLoading = 0;
  // The handlers' connections say what renews a session as a terminal does it.
  renewSessionsFrom('command line');

  // What `createCoreComposition` builds, with the two VS Code backends
  // replaced: a file for the memento, memory for SecretStorage.
  const configStore = fileConfigStore(join(options.storeDir, 'configStore.json'));
  const secrets = new Map<string, string>();
  const secretVault = new SecretVault({
    get: (key) => Promise.resolve(secrets.get(key) ?? saltSecretKept(key)),
    store: (key, value) => {
      secrets.set(key, saltSecretKept(key, value) ?? value);
      return Promise.resolve();
    },
    delete: (key) => {
      secrets.delete(key);
      return Promise.resolve();
    },
  });
  const orgManager = new OrgManager();
  const orgRegistry = new OrgRegistry(configStore, secretVault, orgManager);
  const sfdxBridge = new SfdxBridge();
  const authProvider = new AuthProvider();
  authProvider.setSfdxBridge(sfdxBridge);

  const broker = new MessageBroker();
  broker.setLogFunction(log);
  const router = new MessageRouter(broker);
  const services = headlessServices(configStore, log, options.services);
  const handlers = new ExtensionHandlers({
    log,
    broker,
    stateSync: new WebviewStateSync(broker),
    orgManager,
    orgRegistry,
    configStore,
    secretVault,
    authProvider,
    sfdxBridge,
    services,
  });
  // The late service the Monitor reads (see composition/lateServices.ts).
  handlers.setLiveOperationTracker(new LiveOperationTracker());
  options.compose?.({ handlers, configStore, orgRegistry, orgManager, services, log });
  handlers.registerAll(router);

  // The webview at the far end: it records what it is sent and hands what it
  // sends to whichever listener the broker subscribed.
  const posted: PostedMessage[] = [];
  const waiters = new Set<(message: PostedMessage) => void>();
  let inbound: ((raw: unknown) => void) | undefined;
  const panel = {
    webview: {
      postMessage: (message: PostedMessage): Promise<boolean> => {
        posted.push(message);
        const line = problemLine(message);
        if (line) log(`  ${line}`);
        options.onPost?.(message);
        for (const waiter of [...waiters]) waiter(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: (listener: (raw: unknown) => void) => {
        inbound = listener;
        return {
          dispose: () => {
            inbound = undefined;
          },
        };
      },
    },
  };
  broker.registerPanel(panel as unknown as Parameters<MessageBroker['registerPanel']>[0]);

  return {
    posted,

    async connect(alias: string): Promise<SalesforceOrg> {
      const session = await loadOrg(alias);
      sentLoading += takeLoadingRequests(session);
      // The query OrgHandler types a connection from.
      const identity = await readOrgRecord(alias, () =>
        authProvider.validateConnection(session.accessToken, session.instanceUrl),
      );
      const org = orgFromIdentity(session, identity, {
        typeScratch: options.typeScratchOrgs === true,
      });
      await orgRegistry.saveOrg(org, {
        loginUrl: session.instanceUrl,
        instanceUrl: session.instanceUrl,
        accessToken: session.accessToken,
        username: session.username,
      });
      return org;
    },

    connectingRequests: () => connectionCheckRequests() - checkedBefore + sentLoading,

    request(request: PanelRequest): Promise<PanelAnswer> {
      const send = inbound;
      if (!send) return Promise.reject(new Error('No panel is registered with the broker.'));
      const responseType = request.responseType ?? `${request.type}:response`;
      const timeoutMs = request.timeoutMs ?? PANEL_TIMEOUT_MS;
      // `buildMessage` in the webview: a random id, the type, a timestamp,
      // and the payload only when there is one.
      const message: PostedMessage = {
        id: request.id ?? `wv-${randomUUID()}`,
        type: request.type,
        timestamp: Date.now(),
        ...(request.payload !== undefined ? { payload: request.payload } : {}),
      };
      const startedAt = Date.now();

      return new Promise((resolve) => {
        const finish = (answer: PanelAnswer): void => {
          waiters.delete(waiter);
          clearTimeout(giveUp);
          resolve(answer);
        };
        const waiter = (reply: PostedMessage): void => {
          const outcome = settles(reply, message.id, responseType);
          if (!outcome) return;
          const elapsedMs = Date.now() - startedAt;
          finish({ outcome, message: reply, elapsedMs, late: elapsedMs > timeoutMs });
        };
        const giveUp = setTimeout(
          () => finish({ outcome: 'unanswered', elapsedMs: Date.now() - startedAt, late: true }),
          Math.max(waitMs, timeoutMs),
        );
        waiters.add(waiter);
        // `postEnvelopedMessage` in the webview.
        send({ protocolVersion: PROTOCOL_VERSION, payload: message });
      });
    },
  };
}
