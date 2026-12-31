import type {
  AuditAction,
  BaseMessage,
  ConnectionFacts,
  ConnectionTold,
  ExtensionToWebViewType,
  NotificationAction,
  PayloadOf,
  NotificationMessage,
  MaskingEndedShort,
  RestoreEndedShort,
  OrgFailureFacts,
  GrappeConfig,
  OperationProgress,
  OperationStarted,
  RobustnessConfig,
} from '@sandforge/shared';
import {
  DEFAULT_GRAPPE_CONFIG,
  DEFAULT_ROBUSTNESS_CONFIG,
  isCataloguedErrorCode,
  translateError,
  orgDisplayName,
} from '@sandforge/shared';
import { SaveRefusedError } from '../../adapters/fs/saveRefusal.js';
import { withComeBack } from '../../core/common/callStillRunning.js';
import { extractErrorMessage, extractErrorCode } from '../../core/common/extractErrorMessage.js';
import type { Say } from '../../core/common/say.js';
import { isAuthError, isRefusalAlone } from '../../core/common/isAuthError.js';
import { OrgNotReachedError } from '../../core/common/orgNotReached.js';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';
import { refusedSession, sessionEndedWords } from '../../core/connection/refusedSession.js';
import { ForgeTargetLostError, type TargetLoss } from '../../modules/forge/targetWatch.js';
import type { ErrorResolver, OperationContext } from '../../modules/ai/ErrorResolver.js';
import type { MessageBroker } from '../MessageBroker.js';
import type { OrgManager } from '../../core/connection/OrgManager.js';
import type { OrgRegistry } from '../../core/connection/OrgRegistry.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { SecretVault } from '../../core/storage/SecretVault.js';
import type { AuthProvider } from '../../core/connection/AuthProvider.js';
import type { SfdxBridge } from '../../core/connection/SfdxBridge.js';
import type { WebviewStateSync } from '../WebviewStateSync.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import type { PerformanceTracker } from '../../core/engine/PerformanceTracker.js';
import type { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { OfflineManager } from '../../core/connection/OfflineManager.js';
import type { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { UnreadClassificationQuestion } from '../../core/precheck/unreadClassification.js';
import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { SandboxRefreshDetector } from '../../modules/monitor/SandboxRefreshDetector.js';
import type { RecoveryProgressSource } from '../../modules/recovery/recoveryProgress.js';
import type { Services } from '../../services.js';
import { SentTwiceError } from './sentTwice.js';

/** What a restore asks before writing into an org that is not the one its backup was taken from. */
export interface ReplacedOrgRestoreQuestion {
  /** The org the restore writes to, as the user knows it. */
  alias: string;
  /** The org id the org answered with when the backup was taken. */
  backedUpFrom: string;
  /** The org id it answers with now. */
  now: string;
}

/** Infrastructure services bundle shared across handlers. */
export interface InfraServices {
  performanceTracker: PerformanceTracker;
  productionGuard: ProductionGuard;
  offlineManager: OfflineManager;
  piiDetector: PIIDetector;
  /**
   * Runs that outlive the panel. A handler that starts a long run registers it
   * here so the registry's abort — the window closing, the extension
   * deactivating, a cancel from Live Operations — can still reach it.
   */
  backgroundRegistry: BackgroundOperationRegistry;
  /**
   * Asks the user whether to restore a backup into an org that now answers
   * with another org id than the one it was taken from — a refreshed sandbox,
   * most often. Resolves to their answer. Absent, such a restore is refused:
   * there is nobody to ask.
   */
  confirmRestoreIntoReplacedOrg?: (question: ReplacedOrgRestoreQuestion) => Promise<boolean>;
  /**
   * Asks the user, before a removal's first write, whether to remove the rest
   * of a run when the user SandForge connects as may not delete the records
   * of some of its objects. Resolves to their answer: false stops it with
   * nothing removed. Absent, the rest is removed and the result says what stayed.
   */
  confirmRemovalLeavingUndeletable?: (question: UndeletableRemovalQuestion) => Promise<boolean>;
  /**
   * Asks the user whether the class of a record, a replay that masks, a
   * masking or an erasure in place goes on although the org did not say how it
   * classifies the fields of some objects, each named. Resolves to their
   * answer. Absent, it is refused (`CLASSIFICATION_UNREAD`): there is nobody to ask.
   */
  confirmUnreadClassification?: (question: UnreadClassificationQuestion) => Promise<boolean>;
  /**
   * The window's dialogs a checkpoint's Export… and Import… pick their file
   * in, on the Checkpoints page. Absent, both are refused: there is nowhere
   * to ask, and the page never names a path.
   */
  checkpointFiles?: CheckpointFileDialogs;
  /**
   * Aborted once whoever waits on Compare's metadata deployments stops
   * waiting: a command line a Ctrl-C, a SIGTERM or a SIGHUP stopped. A
   * deployment goes on in its org, which no stop calls back; the handler
   * stops following it, records it in the audit trail as left running, and
   * answers at once. Absent, a deployment is followed to its end or to its
   * wait's bound.
   */
  deploymentsLetGo?: AbortSignal;
}

/**
 * Where a checkpoint's export is saved, and which file an import reads: what
 * the person picks in the window's own dialogs. The page never names a
 * path; the extension keeps the one picked.
 */
export interface CheckpointFileDialogs {
  /** This SandForge's version, which an exported file names. */
  sandforgeVersion: string;
  /**
   * Ask where to save an export, `suggestedName` filled in: the path picked,
   * or undefined when the dialog was closed. Throws, with words to show, for
   * a place that is not on this machine's disk.
   */
  pickExportFile(suggestedName: string): Promise<string | undefined>;
  /** Ask which `.sfcheckpoint` file to import: the path picked, or undefined when the dialog was closed. */
  pickImportFile(): Promise<string | undefined>;
}

/** What a removal asks about the objects whose records its user may not delete. */
export interface UndeletableRemovalQuestion {
  /** The org, as the user knows it. */
  org: string;
  objects: ReadonlyArray<{ objectApiName: string; records: number }>;
  /** The other objects of the run and what the removal sets out to delete of each. */
  rest: ReadonlyArray<{ objectApiName: string; records: number }>;
}

/**
 * The question a panel's removal puts before its first write when the user
 * it runs as may not delete some of the run's objects: asked through the
 * window's modal, or answered "remove the rest" with nobody to ask.
 */
export function undeletableAsker(
  deps: Pick<HandlerDeps, 'infraServices' | 'orgManager' | 'log'>,
  orgId: string,
  origin: string,
): (
  objects: ReadonlyArray<{ objectApiName: string; records: number }>,
  rest: ReadonlyArray<{ objectApiName: string; records: number }>,
) => Promise<boolean> {
  return async (objects, rest) => {
    const named = objects.map((o) => `${o.objectApiName} (${o.records})`).join(', ');
    deps.log(
      `[WARN] ${origin}: the user may not delete ${named} in the target: those records stay`,
    );
    const ask = deps.infraServices?.confirmRemovalLeavingUndeletable;
    if (!ask) return true;
    const org = deps.orgManager.getOrg(orgId);
    return ask({ org: orgDisplayName(org, orgId), objects, rest });
  };
}

/** Core dependencies available to all domain handlers. */
export interface HandlerDeps {
  /** Log function for debug/info output. */
  log: (msg: string) => void;
  /** The language the host's own texts are said in; English where nobody gave one. */
  say?: Say;
  /** Central message broker for webview communication. */
  broker: MessageBroker;
  /** Webview state synchronization service. */
  stateSync: WebviewStateSync;
  /** Manages Salesforce org instances. */
  orgManager: OrgManager;
  /** Persists org credentials and configurations. */
  orgRegistry: OrgRegistry;
  /** Key-value configuration store. */
  configStore: ConfigStore;
  /** Secure secrets storage. */
  secretVault: SecretVault;
  /** Authentication provider for Salesforce connections. */
  authProvider: AuthProvider;
  /** Bridge to the Salesforce CLI (sf/sfdx). */
  sfdxBridge: SfdxBridge;
  /** Optional infrastructure services. */
  infraServices?: InfraServices;
  /**
   * Optional model-backed error resolver (injected with the AI modules by
   * `ExtensionHandlers.setAIModules`). Absent whenever the AI stack is not
   * configured — `aiComposition` only builds it with AI enabled and a stored
   * key — which is exactly when a failed operation must not reach the model.
   * The error catalogue answers either way. See {@link sendOperationFailed}.
   */
  errorResolver?: ErrorResolver;
  /**
   * Optional composition-root Services bundle (adapters + orchestrator factories).
   * When present, handlers should use the factory functions exposed here
   * (e.g. services.seedOrchestrator(deps)) rather than constructing
   * orchestrators inline — see services.ts for the single source of truth.
   */
  services?: Services;
  /**
   * Retry, timeout and Bulk API settings every write path reads. Injected once
   * by the composition root; left out, {@link robustnessConfigOf} answers with
   * the schema defaults.
   */
  robustness?: RobustnessConfig;
  /**
   * The Bulk API 2.0 job limiter. One per window, so the concurrency limit
   * counts the jobs of every run together — Salesforce caps concurrent jobs per
   * org, not per run, and a limiter built per run granted each its own budget.
   */
  bulkManager?: BulkApiManager;
  /** Generates sequential message IDs. */
  nextId: () => string;
  /**
   * Optional org-selection callback (status bar + `org:selected` broadcast).
   * Late-injected from extension.ts — the selection closure is defined after
   * the handlers are constructed (same pattern as setInfraServices).
   */
  onOrgSelected?: (orgId: string) => void;
  /**
   * Which org each registered sandbox answered as last, and the refreshes
   * that changed it. Built by `ExtensionHandlers`; absent in handler tests
   * that do not exercise it.
   */
  sandboxRefreshes?: SandboxRefreshDetector;
  /**
   * How far each refreshed sandbox is back into service, n of N steps: what
   * the launcher's hero shows. Built by `ExtensionHandlers`; absent in
   * handler tests that do not exercise it.
   */
  recoveryProgress?: RecoveryProgressSource;
}

/**
 * How a write refuses to run when the Production Guard it must pass is not
 * there.
 *
 * `infraServices` reaches the handlers after they are built (see
 * `composition/lateServices.ts`), and a host that drives a handler on its
 * own can leave it out. Seven write paths skipped the guard entirely when it
 * was absent and wrote on — to a production org as readily as to a scratch
 * one — while the frozen load refused. Every write path refuses now, with
 * this code and message: a guard that is missing fails closed.
 */
export const PRODUCTION_GUARD_MISSING = {
  code: 'NOT_INITIALIZED',
  message: 'Production Guard is not initialized — infrastructure services missing',
} as const;

/**
 * The refusal of a write with no Production Guard, as an error to reject or
 * throw with: its message, and its code for whoever keys off the kind of
 * failure rather than its English text.
 */
export function productionGuardMissingError(): Error & { code: string } {
  return Object.assign(new Error(PRODUCTION_GUARD_MISSING.message), {
    code: PRODUCTION_GUARD_MISSING.code,
  });
}

/**
 * The codes a write Production Guard stopped goes out with, on every write
 * path: refused by the guard, or cancelled at its confirmation. The page says
 * them in the interface language by these codes; their messages are English.
 */
export const GUARD_REFUSAL = {
  blocked: 'GUARD_BLOCKED',
  declined: 'GUARD_DECLINED',
} as const;

export { ABORTED_BEFORE_START } from '../../modules/audit/auditTrail.js';

/**
 * A write Production Guard refused, as an error to throw: the message every
 * write path words it with, and the code for the catch that answers it.
 */
export function guardBlockedError(reason: string): Error & { code: string } {
  return Object.assign(new Error(`Operation blocked by Production Guard: ${reason}`), {
    code: GUARD_REFUSAL.blocked,
  });
}

/**
 * The code a refusal thrown as {@link guardBlockedError} carries, for the
 * catch that answers it on the error channel; undefined for any other error,
 * which goes out with the default code as before.
 */
export function guardRefusalCode(err: unknown): string | undefined {
  return err instanceof Error && (err as { code?: unknown }).code === GUARD_REFUSAL.blocked
    ? GUARD_REFUSAL.blocked
    : undefined;
}

/** The retry, timeout and bulk settings of a run. */
export function robustnessConfigOf(deps: Pick<HandlerDeps, 'robustness'>): RobustnessConfig {
  return deps.robustness ?? DEFAULT_ROBUSTNESS_CONFIG;
}

/**
 * The Bulk API job limiter of a run: the shared one, or a private one sized by
 * the same settings when nothing was injected.
 */
export function bulkManagerOf(
  deps: Pick<HandlerDeps, 'robustness' | 'bulkManager'>,
): BulkApiManager {
  return deps.bulkManager ?? new BulkApiManager(robustnessConfigOf(deps).bulk.maxConcurrentJobs);
}

/**
 * Interface that all domain handlers must implement.
 *
 * Each handler is responsible for a specific domain of message types
 * and routes incoming messages to the appropriate internal method.
 */
export interface DomainHandler {
  /** Handle an incoming bridge message.
   * @param msg - A request the MessageRouter admitted (or a listed synthetic run).
   * @returns `true` if the message was handled, `false` otherwise.
   */
  handle(msg: InboundRequest): Promise<boolean>;
}

// ── Correlation ─────────────────────────────────────────────────────────────
//
// The webview matches an answer to its request by `correlationId`, and reads a
// falsy one as "no correlation" (useMessageResponse). The only correlation worth
// stamping is therefore the id of a message something is waiting on — which a
// plain `BaseMessage` cannot prove: `{ id: '', type, timestamp }` and a fresh
// UUID both type-check as one. These brands turn that proof into a type; the
// gate in `src/test/correlationGate.ts` rejects the unsound ways around it.

/** Phantom brand of {@link RequestId}: a type only, no value exists at runtime. */
declare const requestIdBrand: unique symbol;

/**
 * The id of a request something is waiting on.
 *
 * Minted in exactly two places: `MessageRouter.route` (a message a webview
 * posted, schema-validated with `id: min(1)`) and {@link syntheticRequest}.
 * A literal, a spread that rewrites the id (`{ ...msg, id: '' }`) or a fresh
 * UUID is not a `RequestId` without a cast, and the gate rejects that cast.
 */
export type RequestId = string & { readonly [requestIdBrand]: true };

/** A request the extension answers: the only valid origin of a response or an error. */
export type InboundRequest = BaseMessage & { readonly id: RequestId };

/** Id prefix of each extension-initiated run. Its keys are the closed list. */
const SYNTHETIC_ID_PREFIX = {
  /** A due sync schedule (`SyncOpsHandler.executeScheduled`); the id is also its operationId. */
  'sync:schedule': 'sync:schedule:',
  /** A pipeline's Sync step (`SyncOpsHandler.executeScheduled`); the id is also its operationId. */
  'sync:pipeline': 'sync:pipeline:',
  /** A pipeline's Seed step (`SeedOpsHandler.seedForPipeline`); the id is also its operationId. */
  'seed:pipeline': 'seed:pipeline:',
  /** An operation queued while offline (`ExtensionHandlers.replayQueuedOperation`). */
  'offline-replay': 'offline-replay-',
} as const;

/** The extension-initiated runs allowed to stand in for a request. */
export type SyntheticRequestKind = keyof typeof SYNTHETIC_ID_PREFIX;

/**
 * Mint the request of an extension-initiated run.
 *
 * No webview hook waits on this id, so the run's errors match no request and
 * the webview leaves request state alone (they still surface through
 * `operation:failed`). What such an error must never do is look uncorrelated —
 * claimed by whatever request is in flight — or reuse a real request's id. The
 * kind prefix keeps the id non-empty and disjoint from webview ids, and every
 * call site is pinned by the gate.
 *
 * @param kind - Which listed run this is.
 * @param key - Unique per run (a UUID, the queued operation id).
 * @param type - The request type the run stands for (e.g. `"sync:execute"`).
 */
export function syntheticRequest(
  kind: SyntheticRequestKind,
  key: string,
  type: string,
): InboundRequest {
  return { id: `${SYNTHETIC_ID_PREFIX[kind]}${key}` as RequestId, type, timestamp: Date.now() };
}

/** Every key some member of the union `U` has. */
type KeyOfAny<U> = U extends unknown ? keyof U : never;

/**
 * The keys of `P` the payload of `T` does not declare, each typed `never`, so
 * that a payload holding one does not compile. TypeScript refuses an excess
 * key written in a literal and lets one through that a spread brings: such a
 * key reached the page with nothing to say that it was sent.
 *
 * A handler that posts for a `type` it is given takes its payload as `P &
 * Undeclared<T, P>` too, or a key escapes there.
 */
export type Undeclared<T extends ExtensionToWebViewType, P> = {
  [K in Exclude<KeyOfAny<P>, KeyOfAny<PayloadOf<T>>>]?: never;
};

/**
 * Build a response message that propagates the request's `id` as `correlationId`.
 *
 * All handlers should use this helper instead of manually constructing response
 * objects so that `useMessageResponse` on the webview side can match responses
 * to the exact request that triggered them.
 *
 * @param deps - Handler dependencies (needs `nextId`).
 * @param request - The incoming request message.
 * @param type - The response message type (e.g. `"seed:describe-global:response"`).
 * @param payload - The response payload, with no key its type does not declare.
 */
export function buildResponse<T extends ExtensionToWebViewType, P extends PayloadOf<T>>(
  deps: Pick<HandlerDeps, 'nextId'>,
  request: InboundRequest,
  type: T,
  payload: P & Undeclared<T, P>,
): BaseMessage & { type: T; payload: PayloadOf<T> } {
  return {
    id: deps.nextId(),
    type,
    timestamp: Date.now(),
    correlationId: request.id,
    payload,
  };
}

/** What a caller may change about a notification it sends. */
export interface NotificationOptions {
  /**
   * How long a toast that is not an error stays up, in milliseconds. `null`
   * keeps it until the user dismisses it: the five-second default is too
   * short for a toast that asks the reader to go and do something.
   */
  autoDismissMs?: number | null;
  /** Buttons rendered under the message. */
  actions?: NotificationAction[];
  /**
   * The code the panel words the message by, in the interface language: the
   * message itself is English, and is what a panel with no wording for the
   * code shows.
   */
  code?: string;
  /** What the panel's wording of `code` says of this one: a count, an org's name. */
  params?: Record<string, string | number>;
  /** Why, in the sentences the run or the org gave it in, for the panel's wording of `code` to hold. */
  said?: string[];
  /** Why an import or a sign-in failed, for the panel to say it in place of the message. */
  facts?: OrgFailureFacts;
  /** What a masking that left something did, for the panel to say it in place of the message. */
  maskingEnded?: MaskingEndedShort;
  /** The same, of a restore. */
  restoreEnded?: RestoreEndedShort;
}

/**
 * Send a notification message to the webview.
 *
 * @param deps - Handler dependencies containing broker and nextId.
 * @param level - Notification severity level.
 * @param title - Short notification title.
 * @param message - Notification body text.
 * @param options - Dismissal delay and action buttons; both default to the
 *   five-second toast with no buttons. An error is sent with no delay.
 */
export function sendNotification(
  deps: Pick<HandlerDeps, 'broker' | 'nextId' | 'log'>,
  level: 'info' | 'success' | 'warning' | 'error',
  title: string,
  message: string,
  options: NotificationOptions = {},
): void {
  // How long an error stays is the panel's to decide (its Notification type
  // says how): the five seconds every error was sent with were ignored.
  const autoDismissMs =
    level === 'error' ? null : options.autoDismissMs === undefined ? 5000 : options.autoDismissMs;
  const notification: NotificationMessage = {
    id: deps.nextId(),
    type: 'notification',
    timestamp: Date.now(),
    payload: {
      level,
      title,
      message,
      ...(autoDismissMs === null ? {} : { autoDismissMs }),
      ...(options.actions ? { actions: options.actions } : {}),
      ...(options.code ? { code: options.code } : {}),
      ...(options.params ? { params: options.params } : {}),
      ...(options.said?.length ? { said: options.said } : {}),
      ...(options.maskingEnded ? { maskingEnded: options.maskingEnded } : {}),
      ...(options.restoreEnded ? { restoreEnded: options.restoreEnded } : {}),
      ...options.facts,
    },
  };
  deps.broker.postToWebview(notification);
  deps.log(`[TX] notification: ${title}`);
}

/**
 * Send operation:started lifecycle message.
 *
 * @param run - What the run does and to which org, as its entry in the audit
 *   trail will say: Home and the launcher name it by them while it runs.
 */
export function sendOperationStarted(
  deps: Pick<HandlerDeps, 'broker' | 'nextId'>,
  operationId: string,
  module: string,
  description: string,
  run?: { action: AuditAction; orgId: string },
): void {
  const msg: OperationStarted = {
    id: deps.nextId(),
    type: 'operation:started',
    timestamp: Date.now(),
    payload: {
      operationId,
      module,
      description,
      ...(run ? { action: run.action, orgId: run.orgId } : {}),
    },
  };
  deps.broker.postToWebview(msg);
}

/**
 * Send operation:progress lifecycle message.
 *
 * @param detail - What else the run says of where it stands: the id of the
 *   deployment a target runs, the object under way (`OperationProgress`).
 */
export function sendOperationProgress(
  deps: Pick<HandlerDeps, 'broker' | 'nextId'>,
  operationId: string,
  percentage: number,
  processedRecords: number,
  totalRecords: number,
  currentStep: string,
  detail?: Pick<OperationProgress['payload'], 'deployId' | 'object'>,
): void {
  const msg: OperationProgress = {
    id: deps.nextId(),
    type: 'operation:progress',
    timestamp: Date.now(),
    payload: {
      operationId,
      percentage,
      processedRecords,
      totalRecords,
      currentStep,
      ...detail,
    },
  };
  deps.broker.postToWebview(msg);
}

/** Send operation:completed lifecycle message. */
export function sendOperationCompleted(
  deps: Pick<HandlerDeps, 'broker' | 'nextId'>,
  operationId: string,
  result: Record<string, unknown>,
): void {
  const msg: BaseMessage & { payload: { operationId: string; result: Record<string, unknown> } } = {
    id: deps.nextId(),
    type: 'operation:completed',
    timestamp: Date.now(),
    payload: { operationId, result },
  };
  deps.broker.postToWebview(msg);
}

/** Runtime brand of {@link UncorrelatedOrigin}. Module-private: no other file can build one. */
const UNCORRELATED = Symbol('sandforge.uncorrelated');

/**
 * Why an error may answer no request: a closed list, empty today.
 *
 * `never` makes {@link uncorrelated} uncallable. A reason is added here, in a
 * reviewed edit that also updates the pin in `HandlerTypes.test.ts` — never at
 * a call site, where backticks, a variable or an import alias used to slip
 * past a source-text allowlist. None of them slips past a type.
 */
export type UncorrelatedReason = never;

/** An error that answers no request, with its reason on record. Built only by {@link uncorrelated}. */
export interface UncorrelatedOrigin {
  readonly [UNCORRELATED]: true;
  /** Why this error answers no request (surfaced in the `[ERR]` log line). */
  readonly reason: UncorrelatedReason;
}

/**
 * What an error answers: a request, or an explicit and listed admission that
 * there is none. Never `undefined`, never a hand-built message.
 */
export type ErrorOrigin = InboundRequest | UncorrelatedOrigin;

/**
 * Declare that an error answers no request.
 *
 * The webview's `useMessageResponse` attributes an error with no
 * `correlationId` to whatever request of that domain is in flight, so this is
 * the documented exception, never a default. Every call site is pinned by the
 * gate in `src/test/correlationGate.ts`.
 *
 * @param reason - One of the listed {@link UncorrelatedReason}s.
 */
export function uncorrelated(reason: UncorrelatedReason): UncorrelatedOrigin {
  return { [UNCORRELATED]: true, reason };
}

/** Optional error metadata. Named, so no call site pads with `undefined`. */
export interface HandlerErrorOptions {
  /** Structured error code for classification (default: `'UNKNOWN'`). */
  code?: string;
  /** Whether the operation can be retried (default: `false`). */
  retryable?: boolean;
  /**
   * Extra fields merged into the error payload (e.g. the offline `retryHint`
   * for transport-level seed failures).
   */
  extraPayload?: Record<string, unknown>;
}

/** What the page is told of a connection that failed the request: see {@link connectionFailureOf}. */
interface ConnectionFailure {
  /** The org it failed on; none for a call that knows its org by its name alone. */
  orgId?: string;
  /** The code the panel words it by; none when the error's own words are kept. */
  code?: OrgConnectionError['code'];
  message: string;
  /** What the panel's words of the code say of this one. */
  facts?: ConnectionFacts;
  /** The message before what it says of the session, which the panel says in its language. */
  said?: string;
  /** Whether the org takes the session no longer, which its Reconnect renews. */
  sessionEnded: boolean;
  /** What took the target of a clone stopped part way, and the code the panel words it by. */
  targetLost?: { loss: TargetLoss; code?: OrgConnectionError['code'] };
}

/** An error that already says how the session is renewed. */
const SAYS_HOW_TO_RENEW = /\breconnect\b|\bsf org login\b/i;

/**
 * The connection failure `err` is, or stands for: one of a connection asked
 * for, or a session an org refused part way through the operation, whose raw
 * words — "Session expired or invalid" — name neither the org nor Reconnect.
 * Of an operation on two orgs, the org is the one whose call was refused.
 *
 * The panel says its own words for an ended session's code, and nothing of
 * the message beside it: an error that says more than the refusal — how many
 * records a masking left with their original values — keeps its words and
 * its handler's code, the org and what renews its session said after them:
 * here in English, for the log, and by the panel in its own language after
 * the words alone. A clone whose target went says that itself, and the panel
 * what took it: {@link targetLostOf}.
 */
function connectionFailureOf(err: unknown): ConnectionFailure | undefined {
  const said = extractErrorMessage(err);
  if (err instanceof OrgConnectionError) {
    const { orgId, code, facts } = err;
    return { orgId, code, message: said, facts, sessionEnded: code === 'ORG_AUTH_EXPIRED' };
  }
  if (err instanceof ForgeTargetLostError) return targetLostOf(err);
  // A call that found no way to its org part way through the operation.
  if (err instanceof OrgNotReachedError && err.words !== undefined) {
    return { ...err.words, message: said, sessionEnded: false };
  }
  // Made of one: it knows its org, where the last refusal noted may be of the
  // other, renewed since.
  const cause = err instanceof Error ? err.cause : undefined;
  if (cause instanceof OrgConnectionError && cause.code === 'ORG_AUTH_EXPIRED') {
    return { orgId: cause.orgId, message: said, sessionEnded: true };
  }
  const refused = isAuthError(err) ? refusedSession() : undefined;
  if (refused === undefined) return undefined;
  const ended = sessionEndedWords(refused);
  if (isRefusalAlone(err)) {
    const known = new OrgConnectionError(
      'ORG_AUTH_EXPIRED',
      refused.org,
      `${ended} (cause: ${said})`,
      undefined,
      { org: refused.alias },
    );
    return connectionFailureOf(known);
  }
  if (SAYS_HOW_TO_RENEW.test(said))
    return { orgId: refused.org, message: said, sessionEnded: true };
  const sentence = `${said}${/[.!?]$/.test(said) ? '' : '.'}`;
  return {
    orgId: refused.org,
    message: `${sentence} ${ended}`,
    said: sentence,
    facts: { org: refused.alias },
    sessionEnded: true,
  };
}

/**
 * A clone stopped part way, its target gone, under its handler's code: what
 * took the target goes beside it, for the panel to say that, then to take the
 * run up.
 */
function targetLostOf(err: ForgeTargetLostError): ConnectionFailure {
  const { loss, trouble } = err;
  // Refused by a call of the run, the session is of the org noted last.
  const refused = loss === 'session' && trouble?.orgId === undefined ? refusedSession() : undefined;
  const orgId = trouble?.orgId ?? refused?.org;
  const facts = trouble?.facts ?? (refused && { org: refused.alias });
  return {
    message: err.message,
    ...(orgId !== undefined ? { orgId } : {}),
    ...(facts ? { facts } : {}),
    sessionEnded: loss === 'session' && orgId !== undefined,
    targetLost: { loss, ...(trouble ? { code: trouble.code } : {}) },
  };
}

/** What the panel words `connection` by, and offers Reconnect on its org for, as an error's payload carries it. */
function toldOf(connection: ConnectionFailure | undefined): ConnectionTold {
  if (connection === undefined) return {};
  const { orgId, facts, said, sessionEnded, targetLost } = connection;
  return {
    ...(orgId !== undefined ? { orgId } : {}),
    ...(facts ? { connection: facts } : {}),
    ...(said !== undefined ? { said } : {}),
    // Offers Reconnect on that org, under whatever code the error came.
    ...(sessionEnded ? { sessionEnded: true as const } : {}),
    ...(targetLost ? { targetLost } : {}),
  };
}

/**
 * The same of `err`, with its code, for a failure the panel hears of in
 * another message than the error of its request: the end of an operation, a
 * session that did not start; nothing of an error that is no connection's.
 */
export function connectionToldOf(err: unknown): ConnectionTold {
  const connection = connectionFailureOf(err);
  return { ...(connection?.code ? { code: connection.code } : {}), ...toldOf(connection) };
}

/** A handler's code for whatever failed it, which says less than why the connection did. */
const CATCH_ALL_CODE = /^(?:UNKNOWN|[A-Z_]+_ERROR)$/;

/**
 * Log an error and send an error response message to the webview.
 *
 * Consolidates the repeated catch-block pattern found across domain handlers:
 * extract message, log `[ERR]`, post typed error message, log `[TX]`.
 *
 * `origin` is required, positional and branded: an error can name only a
 * request the router admitted, a listed synthetic run, or a listed reason for
 * naming none. It used to be the 8th parameter and optional, which
 * meant seven arguments — three of them `undefined` padding — stood between a
 * handler and the correct call; 85 of 121 call sites took the shortcut and
 * shipped errors the webview could only misattribute. Everything genuinely
 * optional now lives in `options`, so nothing can ever push `origin` out of
 * reach again.
 *
 * @param deps - Handler dependencies containing log, broker, and nextId.
 * @param context - Short label for the log prefix (e.g. `"sync:describe-global"`).
 * @param messageType - The outgoing message type (e.g. `"sync:error"`).
 * @param origin - The request this error answers (an {@link InboundRequest}), or `uncorrelated(reason)`.
 * @param err - The caught unknown error value.
 * @param options - Optional `code`, `retryable` and `extraPayload`.
 */
export function sendHandlerError(
  deps: Pick<HandlerDeps, 'log' | 'broker' | 'nextId'>,
  context: string,
  messageType: string,
  origin: ErrorOrigin,
  err: unknown,
  options: HandlerErrorOptions = {},
): void {
  // A connection failure carries its own code and org, so every module's
  // error names them without each handler having to: the panel words the
  // code and offers Reconnect on the org where the run failed.
  const connection = connectionFailureOf(err);
  const said = extractErrorMessage(err);
  const message = connection?.message ?? said;
  const orphan = UNCORRELATED in origin;
  // A file the disk did not take: the page says why, and what to do about it.
  const { why, path } = err instanceof SaveRefusedError ? err.refused : {};
  const own = err instanceof SentTwiceError ? err.code : 'UNKNOWN';
  const given = why !== undefined ? 'SAVE_REFUSED' : (options.code ?? own);
  const code = CATCH_ALL_CODE.test(given) ? (connection?.code ?? given) : given;
  if (!orphan) {
    noteHintShownInPanel(deps.broker, message, code);
    // What `operation:failed` says of the same failure keeps the org's words.
    if (message !== said) noteHintShownInPanel(deps.broker, said, given);
  }
  deps.log(
    `[ERR] ${context}: ${message}${orphan ? ` (uncorrelated: ${String(origin.reason)})` : ''}`,
  );
  const errMsg: BaseMessage & {
    payload: { message: string; code: string; retryable: boolean } & Record<string, unknown>;
  } = {
    id: deps.nextId(),
    type: messageType,
    timestamp: Date.now(),
    // Correlating the error to its request lets the webview drop stale error
    // responses (same contract as buildResponse: correlationId = request.id).
    ...(orphan ? {} : { correlationId: origin.id }),
    payload: {
      message,
      code,
      retryable: options.retryable ?? false,
      ...toldOf(connection),
      ...(why !== undefined ? { why, path } : {}),
      ...options.extraPayload,
    },
  };
  // What its words say to wait for, for a script too: `retryAt`.
  errMsg.payload = withComeBack(errMsg.payload);
  deps.broker.postToWebview(errMsg);
  deps.log(`[TX] ${messageType}: ${message}`);
}

/** The shape every orchestrator's optional `onGrappeEvent` callback receives. */
export interface GrappeEventEnvelope {
  type: string;
  payload: Record<string, unknown>;
}

/**
 * Forward an orchestrator grappe event onto the bridge.
 *
 * The three orchestrators (seed, sync, autopilot) emit `grappe:started`,
 * `grappe:partitionProgress` and `grappe:completed` through an OPTIONAL
 * injected callback. Nothing assigned it, so BridgeProvider's three listeners
 * and the whole Grappe page were fed by no one. Every construction site must
 * pass this — see the guard in shared's `emittedChannels.test.ts`.
 */
export function postGrappeEvent(
  deps: Pick<HandlerDeps, 'broker' | 'nextId'>,
  event: GrappeEventEnvelope,
): void {
  const msg: BaseMessage & { payload: Record<string, unknown> } = {
    id: deps.nextId(),
    type: event.type,
    timestamp: Date.now(),
    payload: event.payload,
  };
  deps.broker.postToWebview(msg);
}

/**
 * Build the grappe configuration from the `sandforge.grappe.*` settings
 * (contributed in package.json).
 *
 * Returns `undefined` when the settings bundle is unavailable or grappe is
 * off, which is what every `isGrappeActive()` reads as "stay sequential" —
 * partitioned execution is opt-in and must never turn itself on.
 */
export function readGrappeConfig(services: Services | undefined): GrappeConfig | undefined {
  const get = services?.getSandforgeSetting;
  if (!get || !get<boolean>('grappe.enabled', false)) {
    return undefined;
  }
  return {
    enabled: true,
    autoActivateThreshold: get<number>('grappe.autoActivateThreshold', 10_000),
    // Not a contributed setting: every grappe path is a sequential for-await
    // loop, so there is nothing to size. It was published as
    // `sandforge.grappe.maxWorkers` — "partitions processed concurrently" — for
    // one release, promising a concurrency that does not exist anywhere.
    maxWorkers: DEFAULT_GRAPPE_CONFIG.maxWorkers,
    grappeSize: get<number>('grappe.grappeSize', 5000),
    strategy: 'round_robin',
    backPressure: {
      enabled: false,
      maxQueueDepth: 3,
      highWaterMark: 80,
      lowWaterMark: 60,
      strategy: 'pause',
      monitoringInterval: 5000,
    },
    checkpointing: true,
    isolationLevel: 'per_grappe',
  };
}

/** Deps {@link sendOperationFailed} needs; the resolution ones are optional. */
type OperationFailedDeps = Pick<HandlerDeps, 'broker' | 'nextId'> &
  Partial<Pick<HandlerDeps, 'errorResolver' | 'log'>>;

/**
 * What the handler knows about the operation that failed.
 *
 * It goes into the model's prompt only: the lifecycle message does not carry
 * it, and the resolver remembers an answer under the code and the message, so
 * one failure raised by two runs is still asked about once.
 *
 * A failure SandForge wrote itself (see {@link SANDFORGE_AUTHORED_FAILURES})
 * is never asked about, so the context several call sites hand over with one
 * is carried for uniformity and never read.
 */
export interface OperationFailureContext {
  module: 'seed' | 'sync' | 'dataops' | 'automation';
  /** The request that started the operation (e.g. `"dataops:rollback"`). */
  operation?: string;
  /** The object in progress, or every object of the run, comma-separated. */
  objectName?: string;
  /** The batch size the objects were written with. */
  batchSize?: number;
}

/** Optional `operation:failed` metadata. Named, so no call site pads with `undefined`. */
export interface OperationFailedOptions {
  /** Extra fields merged into the lifecycle payload (e.g. the offline `retryHint`). */
  extraPayload?: Record<string, unknown>;
  /** What is known about the operation, for the fix suggestion. */
  context?: OperationFailureContext;
  /**
   * The message is a refusal SandForge wrote itself, at the call site that
   * wrote it: never asked about, whatever it says. The list of messages below
   * caught only the ones a regex was added for, and the refusals Seed words for
   * its storage and its emails — the org's alias or username, its flows, its
   * permission sets — went to the model with every panel open, for an answer
   * that could only repeat them.
   */
  authored?: boolean;
}

/**
 * The object and batch size of a failure's context, from a run's object list.
 *
 * A handler's `catch` does not see which object a multi-object run was on, so
 * every name is given, and the batch size only when the objects share one.
 */
export function objectsFailureContext(
  objects: ReadonlyArray<{ objectApiName: string; batchSize?: number }>,
): Pick<OperationFailureContext, 'objectName' | 'batchSize'> {
  const sizes = new Set(objects.map((o) => o.batchSize));
  const [batchSize] = sizes;
  return {
    ...(objects.length > 0
      ? { objectName: [...new Set(objects.map((o) => o.objectApiName))].join(', ') }
      : {}),
    ...(sizes.size === 1 && batchSize !== undefined ? { batchSize } : {}),
  };
}

/**
 * Send the `operation:failed` lifecycle message and resolve the failure once.
 *
 * This is the only emitter of `operation:failed`, which is why the resolution
 * belongs here: the broker fans the message out to every open panel, so a
 * panel that answers what it receives turns one failed operation into one
 * resolution *per panel* — and a panel cannot do it well anyway, since all it
 * gets is the rendered message. The answer is shown by the host, once, for
 * the same reason.
 */
export function sendOperationFailed(
  deps: OperationFailedDeps,
  operationId: string,
  error: string,
  retryable: boolean,
  options: OperationFailedOptions = {},
): void {
  const msg: BaseMessage & {
    payload: { operationId: string; error: string; retryable: boolean } & Record<string, unknown>;
  } = {
    id: deps.nextId(),
    type: 'operation:failed',
    timestamp: Date.now(),
    payload: { operationId, error, retryable, ...options.extraPayload },
  };
  deps.broker.postToWebview(msg);
  if (options.authored === true) return;
  resolveFailedOperation(deps, error, options.context);
}

/**
 * Failure messages SandForge writes itself.
 *
 * None of them is a Salesforce error: the error catalogue cannot answer
 * them, and the model can only paraphrase what they already say — at the cost
 * of a call, and of the org ids several of them name. Matched here, on the
 * message, because a handler that throws one of them reaches
 * `sendOperationFailed` through a generic `catch` that no call-site flag sees.
 * A refusal sent where it is written says so instead
 * (`OperationFailedOptions.authored`), and needs no line here.
 */
const SANDFORGE_AUTHORED_FAILURES: readonly RegExp[] = [
  // A declined production confirmation (every write path).
  /^Operation cancelled by user\b/,
  // ProductionGuard refusals, rethrown by the write paths.
  /^Operation blocked by Production Guard: /,
  // A write refused because its Production Guard was never injected.
  /^Production Guard is not initialized\b/,
  // The guards of a request sent twice and of an org's lock.
  /^The same request was sent twice, /,
  /^A backup or rollback operation is already running for org /,
  // CrudFlsGuard refusals, said under its code, and as a sync rethrows one.
  /^Object describe not available for '/,
  /^CRUD_FLS_DENIED: /,
  /^CRUD\/FLS check failed for /,
  // Rollback preconditions.
  /^No backup found for operation /,
  /^Backup \S+ was taken from org /,
  /^Restore not run: /,
  // The pipeline runner's fallback when a failed run carries no error.
  /^Pipeline failed$/,
  // A pipeline refused before its first step: a step type that cannot run in
  // a pipeline yet, or a Delay or Condition step with nothing to act on.
  /^Pipeline did not start: /,
  // A pipeline stopped by sandforge.pipeline.timeout.
  /^Pipeline ran out of time: /,
  // ConnectionHelper, before any call reaches the org: an unknown org, a
  // missing session, a malformed CLI username. The first two carry the org Id.
  /^Org not found: /,
  /^No credentials for org /,
  /^Invalid username format: /,
];

/** Whether a failure message is one SandForge wrote, rather than one the org returned. */
function isSandForgeAuthoredFailure(message: string): boolean {
  return SANDFORGE_AUTHORED_FAILURES.some((pattern) => pattern.test(message));
}

/** How long after a panel was sent an error its hint counts as shown there. */
const SHOWN_IN_PANEL_MS = 10_000;

/**
 * The codes whose hint a panel was sent an error with, and when, per broker:
 * the panel that asked shows the hint under that error.
 */
const hintsShownInPanel = new WeakMap<object, Map<string, number>>();

/**
 * Note that the panel waiting on a request is being sent an error the error
 * catalogue explains: its banner shows the hint under it (`ErrorBanner`'s
 * code), so the notification about the same failure would say it twice.
 */
function noteHintShownInPanel(broker: object, message: string, code: string): void {
  const hint = translateError(message, { code });
  if (!hint?.actionKey) return;
  const shown = hintsShownInPanel.get(broker) ?? new Map<string, number>();
  const now = Date.now();
  for (const [known, at] of shown) if (now - at > SHOWN_IN_PANEL_MS) shown.delete(known);
  shown.set(hint.code, now);
  hintsShownInPanel.set(broker, shown);
}

/** Whether a panel was just sent an error with the hint of `code` under it. */
function hintWasShownInPanel(broker: object, code: string): boolean {
  const at = hintsShownInPanel.get(broker)?.get(code);
  return at !== undefined && Date.now() - at <= SHOWN_IN_PANEL_MS;
}

/**
 * Find a fix suggestion for a failure and have the host show it once.
 *
 * The error catalogue answers first, AI on or off — the one every panel reads
 * its hints from, so the notification says what the hint says. It is keyed
 * on the code, which is recovered from the message with
 * {@link extractErrorCode}, the inverse of the `CODE: text` shape
 * `extractErrorMessage` produces. Only what the catalogue cannot answer goes
 * to the model, and only while the AI stack is wired.
 *
 * Nothing is shown when the panel that ran the operation was just sent the
 * same failure and shows its hint under it: the host's own table and the
 * panel's hint used to fire together, and gave conflicting advice. Nothing is
 * asked when no SandForge view is open — a scheduled run failing with every
 * panel closed has nobody to show an answer to — nor about a message
 * SandForge wrote itself.
 *
 * Fire-and-forget: the caller is on an error path and must not wait, and a
 * resolution that fails is an extra the user never asked for — it is logged,
 * not surfaced.
 */
function resolveFailedOperation(
  deps: OperationFailedDeps,
  error: string,
  context: OperationContext = {},
): void {
  const watched = deps.broker.panelCount > 0;
  if (!watched || isSandForgeAuthoredFailure(error)) return;

  const errorCode = extractErrorCode(error, isCataloguedErrorCode) ?? 'UNKNOWN';
  const known = translateError(error, { code: errorCode });
  if (known?.actionKey) {
    if (hintWasShownInPanel(deps.broker, known.code)) return;
    deps.broker.showFixSuggestion({
      source: 'catalogue',
      code: known.code,
      actionKey: known.actionKey,
    });
    return;
  }

  const resolver = deps.errorResolver;
  if (!resolver) return;

  resolver
    // A line the handler could not fill is left out of the prompt.
    .resolveError({ errorCode, message: error }, context)
    .then((resolution) => {
      deps.broker.showFixSuggestion({ source: 'model', text: suggestedFix(resolution) });
    })
    .catch((err: unknown) => {
      deps.log?.(`[ERR] operation:failed resolution: ${extractErrorMessage(err)}`);
    });
}

/** The line a notification has room for: the first suggestion, else the explanation. */
function suggestedFix(resolution: {
  explanation: string;
  suggestions: ReadonlyArray<{ description: string }>;
}): string {
  return resolution.suggestions[0]?.description || resolution.explanation;
}
