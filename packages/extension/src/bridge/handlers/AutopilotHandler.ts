import type {
  AuditObjectCounts,
  AutopilotFitReport,
  AutopilotGraph,
  AutopilotLookupsNotFilled,
  AutopilotStatusesNotApplied,
  StatusesGivenShort,
  AutopilotNodeProgress,
  AutopilotNodeRunStatus,
  AutopilotOneLineTexts,
  AutopilotPlanScope,
  AutopilotPlanDuplicateRules,
  AutopilotPlanPicklists,
  AutopilotPlanRequiredFields,
  AutopilotPlanValidationRules,
  AutopilotPlanWriteGate,
  ExecutionPlan,
  ComplianceProfile,
  AutopilotAnonymizationRule,
  AutopilotObjectCutShort,
  AutopilotStopLeftover,
  EmailRelationMissing,
  ForgeContactPointsReport,
} from '@sandforge/shared';
import { FORGE_MAX_RECORDS_PER_OBJECT_BOUND, guardTierOf, orgDisplayName } from '@sandforge/shared';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { AutopilotSecondRun } from './autopilotSecondRun.js';
import { organizationIdNowOf } from './organizationIdNow.js';
import type { EarlierRunsTold } from '../../modules/autopilot/autopilotRuns.js';
import {
  buildResponse,
  sendNotification,
  sendHandlerError,
  PRODUCTION_GUARD_MISSING,
  GUARD_REFUSAL,
  guardBlockedError,
} from './HandlerTypes.js';
import { sendAutopilotNotice } from './autopilotNotices.js';
import { answerRunPause, runPausePayloadSchema, type RunPauseAction } from './runPause.js';
import {
  validatePayload,
  autopilotListObjectsPayloadSchema,
  autopilotCountObjectsPayloadSchema,
  autopilotScanSchemaPayloadSchema,
  autopilotGeneratePlanPayloadSchema,
  autopilotExecutePayloadSchema,
  autopilotFitPlanPayloadSchema,
  autopilotSkipNodePayloadSchema,
} from '../validatePayload.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { A_USER } from '../../core/common/platformRecords.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import type {
  AutopilotOrchestrator,
  AutopilotPlanFit,
  AutopilotRunConnections,
} from '../../modules/autopilot/AutopilotOrchestrator.js';
import type {
  AutopilotConnection,
  FieldDescribeResult,
  SchemaScanResult,
} from '../../modules/autopilot/SchemaScanner.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { TimeoutManager } from '../../core/engine/TimeoutManager.js';
import { describedLookups } from '../../core/metadata/describedLookups.js';
import {
  parseRecordTypeInfos,
  type RecordTypeAvailability,
} from '../../core/metadata/recordTypeAvailability.js';
import type { PlanPicklistReads } from '../../modules/autopilot/planPicklists.js';
import { withoutRowsNotWritten } from '../../modules/autopilot/planEmailRelations.js';
import {
  leftToThePlatformByObject,
  rowsIn,
  rowsLeftOutOfThePlan,
  rowsNotWritten,
  type RowsLeftOutOfThePlan,
} from '../../modules/autopilot/planPlatformRows.js';
import { lookupsOfCycles, planInWriteOrder } from '../../modules/autopilot/planOrder.js';
import {
  DEFAULT_CONFIRM_ABOVE_RECORDS,
  checkpointPartOf,
  limitsOfOrg,
  readApiBudget,
  readDataStorage,
  readEmailLimits,
  rowBytesOf,
  storageCheckOf,
  storageCountedOf,
  type ApiBudget,
  type DataStorage,
  type StorageCheck,
  type WritePlan,
} from '../../modules/forge/ForgeRunGate.js';
import { fitBudgetOf } from '../../modules/forge/fitBudget.js';
import { FORGE_QUERY_MAX_RECORDS } from '../../modules/forge/queryAllPages.js';
import type { FieldInfo } from '../../modules/forge/ForgeExecutor.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import {
  autopilotAuditFitOf,
  expectedRequestsOf,
  planWriteGateOf,
} from '../../modules/autopilot/autopilotPlanGate.js';
import {
  autopilotRunStatus,
  directRelationsOfRun,
  linkedWithoutOfRun,
  recordsOfRun,
} from '../../modules/autopilot/autopilotRunStatus.js';
import {
  autopilotApiCheck,
  autopilotEmails,
  autopilotReadBackOf,
  autopilotSourceApiCheck,
  autopilotWritePlan,
  gateAutopilotWrite,
  objectsThePlanWrites,
  sourceReadBeforeOf,
  AUTOPILOT_FIT_CODES,
  AUTOPILOT_GATE_CODES,
  type AutopilotCheckpointFirst,
  type AutopilotEmails,
} from '../../modules/autopilot/AutopilotRunGate.js';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
  runEmailsOf,
  type RunEmails,
  type RunEmailsInput,
} from '../../modules/forge/targetDeliverability.js';
import { emailsRefusalWords, runEmailsDetailsOf } from '../../modules/forge/runEmailsSaid.js';
import {
  beforeRunFailedWords,
  type BeforeRunAsk,
  type BeforeRunCheckpoints,
} from '../../modules/checkpoint/beforeRunCheckpoint.js';
import { contactPointsOfRun } from '../../modules/autopilot/keptContactPoints.js';
import {
  classificationNotReadOf,
  copiedCheckboxesOf,
  detectPersonalFields,
  withClassificationRefusals,
  withCopiedCheckboxes,
  withPersonalFields,
} from '../../modules/autopilot/personalFields.js';
import {
  readOrgClassification,
  toolingReadOf,
  type OrgClassificationRead,
} from '../../core/precheck/readOrgClassification.js';
import { emptyCounts, noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import {
  isMuteRefusedError,
  muteForRun,
  muteLeaseRequests,
  muteOrgOf,
  type MuteLeaseOptions,
  type RunMute,
} from '../../modules/forge/AutomationMuteLease.js';
import {
  auditMutedOf,
  stillRunningOf,
  type ForgeTargetAutomation,
  type MutedAutomation,
  type RunCheckpointInfo,
  type RunCheckpointRequest,
  type RunCheckpointTaken,
} from '@sandforge/shared';
import { RUN_CANCELLED, contactPointsAudit } from '../../modules/forge/forgeAudit.js';
import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import type { ProductionGuard } from '../../core/precheck/ProductionGuard.js';

/** Message types handled by AutopilotHandler. */
const AUTOPILOT_TYPES = new Set([
  'autopilot:list-objects',
  'autopilot:count-objects',
  'autopilot:scan-schema',
  'autopilot:generate-plan',
  'autopilot:fit-plan',
  'autopilot:fit-undo',
  'autopilot:execute',
  'autopilot:pause',
  'autopilot:resume',
  'autopilot:skip-node',
  'autopilot:compliance-report',
]);

/** Max tracked operations; oldest non-executing entries are evicted beyond this. */
const MAX_TRACKED_OPERATIONS = 10;

/** How long the target may take to say what data storage it has left, or which fields its objects have. */
const LIMITS_TIMEOUT_MS = 30_000;

/** How long the read of the target's automation may take, as Forge's may. */
const AUTOMATION_TIMEOUT_MS = 60_000;

/**
 * The mark of a run of this handler as a checkpoint taken before it names its
 * own: the id of its request, under Autopilot's name, so that no request id
 * of another page's run can ever pass for it.
 */
function ownMarkOf(requestId: string): string {
  return `autopilot:${requestId}`;
}

/** The writes an Autopilot run makes of the objects of its plan: it inserts them, then updates what it inserted. */
const AUTOPILOT_WRITES = (_objectApiName: string, write: string): boolean =>
  write === 'insert' || write === 'update';

/**
 * How a request is refused while the Autopilot module has not reached the
 * handler: its nine modules load after activation (see
 * `composition/autopilotComposition.ts`), and a host whose load failed never
 * gets one. Not `NOT_INITIALIZED`: under that code the page says Production
 * Guard is missing.
 */
export const AUTOPILOT_NOT_READY = {
  code: 'AUTOPILOT_NOT_READY',
  message: 'Autopilot module is not initialized.',
} as const;

/**
 * How a second run is refused while one writes to the same target: started
 * again — a second click once the page had stopped waiting — it wrote every
 * table twice, and nothing takes either copy back.
 */
export const AUTOPILOT_RUNNING = {
  code: 'AUTOPILOT_RUNNING',
  message:
    "An Autopilot run is still writing to this target org: Monitor's Live Operations shows " +
    'where it is. Start another once it has ended.',
} as const;

/** How a run is refused whose page names other orgs than its plan was made for. */
export const AUTOPILOT_ORGS_CHANGED = {
  code: 'AUTOPILOT_ORGS_CHANGED',
  message:
    'The plan was made for other orgs than those the page names, and nothing was written. ' +
    'Go back to the objects and press Next: the plan is made again for the orgs picked.',
} as const;

/**
 * The requests the page sends without waiting for an answer — Pause, Resume
 * and Skip — for which a notification is the only word that reaches the user.
 */
const SENT_WITHOUT_WAITING = new Set([
  'autopilot:pause',
  'autopilot:resume',
  'autopilot:skip-node',
]);

/**
 * Per-operation autopilot flow state (scan → plan → execute → report).
 *
 * One entry is created per `autopilot:scan-schema` request. The fixed message
 * protocol carries no operation id, so follow-up requests attach to the most
 * recently opened operation — the same "latest wins" semantics the previous
 * shared-fields version had, minus the cross-operation clobbering: each
 * request works on its own operation context and never re-reads shared fields
 * after an `await`.
 */
interface AutopilotOperation {
  /** Operation id (the scan-schema request id, echoed back as correlationId). */
  readonly id: string;
  /**
   * Target org captured at scan time: the one the run writes to. The
   * production guard resolves the org tier from this value when the operation
   * reaches `autopilot:execute`, whose own ids are only checked against it.
   */
  readonly targetOrgId: string;
  /** Source org captured at scan time: where the run's records come from. */
  readonly sourceOrgId: string;
  /**
   * The connections the scan read the two orgs by, which the run reads and
   * writes by: a scan made since, of another target, changes nothing of it.
   */
  connections?: AutopilotRunConnections;
  /** Schema scan result, set once the scan completes. */
  scanResult?: SchemaScanResult;
  /** Dependency graph built from the scan result. */
  graph?: AutopilotGraph;
  /** Compliance profile built at generate-plan time. */
  profile?: ComplianceProfile;
  /** Anonymization rules derived from the profile. */
  rules?: AutopilotAnonymizationRule[];
  /** Execution plan generated from the graph. */
  plan?: ExecutionPlan;
  /**
   * The plan fitted to the target's storage, while it is the one under
   * review. `scanResult`, `graph` and `plan` stay the plan it was fitted from:
   * every fit starts from them, and Undo goes back to them.
   */
  fit?: OperationFit;
  /**
   * The target's validation rules on the objects of the plan fits start
   * from, read once as its first plan was made: a plan of another framework,
   * or fitted, writes the same objects or some of them.
   */
  validationRules?: Promise<AutopilotPlanValidationRules>;
  /**
   * The target's active duplicate rules on the same objects, read once too:
   * named with each plan, and again with the result of its run.
   */
  duplicateRules?: Promise<AutopilotPlanDuplicateRules>;
  /**
   * The target's fields, by object, as its plans tell by them which texts of
   * one line their run reads and which fields it requires that the run does
   * not write: described once, and again where it was refused. The run
   * describes the target itself, for what it may send: access given since the
   * plan is seen.
   */
  targetFields?: Map<string, Promise<readonly FieldDescribeResult[]>>;
  /** The target's record types of each object so described, Master among them. */
  targetRecordTypes?: Map<string, readonly RecordTypeAvailability[]>;
  /**
   * The requests that read what is under a record refused for such a field,
   * and those that counted the rows left out of the plan, plan after plan.
   */
  requiredRequests?: number;
  /** The rows the run of a plan reads and does not write, counted once for its scan and its rules. */
  leftOutOfThePlan?: {
    scan: SchemaScanResult;
    rules: readonly AutopilotAnonymizationRule[];
    counted: Promise<RowsLeftOutOfThePlan>;
  };
  /**
   * Per object, what the last run of the operation wrote, as its nodes
   * settled: what the compliance report counts, the plan's counts aside.
   */
  written?: ReadonlyMap<string, AuditObjectCounts>;
  /** The objects of that run an insert call of which lost its answer: the target may hold more. */
  mayHaveWritten?: readonly string[];
}

/** A plan fitted to the target's storage, what it runs with and what its fit came to. */
type OperationFit = NonNullable<AutopilotPlanFit['fitted']> & { report: AutopilotFitReport };

/** The objects a plan writes that hold records, by `counts`, in the order of its waves. */
function objectsHolding(
  plan: Pick<ExecutionPlan, 'waves'>,
  counts: ReadonlyMap<string, number>,
): string[] {
  return objectsThePlanWrites(plan).filter((name) => (counts.get(name) ?? 0) > 0);
}

/**
 * Domain handler for autopilot-related webview-to-extension messages.
 *
 * Manages the full autopilot lifecycle: schema scanning, plan generation,
 * execution with pause/resume/skip, and compliance reporting. Flow state lives
 * in per-operation contexts ({@link AutopilotOperation}) keyed by operation id,
 * so concurrent scans/plans/executions cannot overwrite each other's state.
 */
export class AutopilotHandler implements DomainHandler {
  /** Tracked autopilot operations by operation id (bounded, oldest-first eviction). */
  private readonly operations = new Map<string, AutopilotOperation>();
  /** Operation that follow-up requests attach to (protocol carries no operation id). */
  private currentOperationId?: string;
  /**
   * Operations currently inside executePlan — the target of pause/resume/skip
   * —, each with the request of its run, which Live Operations lists it
   * under, and whether it is held.
   */
  private readonly executingOperations = new Map<string, { requestId: string; held: boolean }>();
  /**
   * The target orgs a run writes to now, from its request on — before the
   * guard's question, which waits on a person — until it ends, each with the
   * id of the request of the run writing to it: one run at a time on a target.
   */
  private readonly writingTargets = new Map<string, string>();
  /**
   * What a run asked to take a checkpoint of what it writes before its first
   * write takes it through (`Checkpoint first`). Without it, such a run is
   * refused before its question, nothing written.
   */
  private beforeRunCheckpoints?: BeforeRunCheckpoints;
  /** What the last run between the two orgs left, and what this one keeps for the next. */
  private readonly again: AutopilotSecondRun;
  private orchestrator?: AutopilotOrchestrator;
  private registry?: BackgroundOperationRegistry;
  private liveTracker?: LiveOperationTracker;
  /**
   * What reads the target's automation for a run's gate: the handler's own
   * reader, as Forge reads it, unless another is set. It was Forge's, handed
   * over once Forge's composition had loaded: a run started before that, the
   * Forge page never opened, counted none of the emails the target's flows
   * send, and said so.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };
  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;

  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {
    this.again = new AutopilotSecondRun(deps);
  }

  /** Where the extension keeps what each run created, for the next to be told of it. */
  setStorage(storagePath: string): void {
    this.again.setStorage(storagePath);
  }

  /** Who is told of a run whose file was dropped though its org still holds records of it. */
  setRunDropped(onDropped: NonNullable<AutopilotSecondRun['onDropped']>): void {
    this.again.onDropped = onDropped;
  }

  /**
   * Another reader of the target's automation than the handler's own: a run's
   * gate counts the emails the target's flows send as the plan's records go in.
   */
  setTargetAutomation(reader: Pick<TargetAutomationReader, 'read'>): void {
    this.targetAutomation = reader;
  }

  /** The handler's own reader of the target's automation, as Forge reads it, off the activation path. */
  private ownReader(): Promise<TargetAutomationReader> {
    this.reader ??= import('../../modules/forge/TargetAutomationReader.js').then(
      ({ TargetAutomationReader, targetAutomationQueries }) =>
        new TargetAutomationReader(
          targetAutomationQueries((orgId) =>
            getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager),
          ),
        ),
    );
    return this.reader;
  }

  /** Inject autopilot orchestrator. */
  setOrchestrator(orchestrator: AutopilotOrchestrator): void {
    this.orchestrator = orchestrator;
  }

  /**
   * Inject the registry `execution:abort` stops runs through. Each run is
   * registered under the id of its `autopilot:execute` request.
   */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /** Inject the tracker the Monitor's Live Operations lists runs from. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /** Inject what a run takes a checkpoint of what it writes before its first write through. */
  setBeforeRunCheckpoints(checkpoints: BeforeRunCheckpoints): void {
    this.beforeRunCheckpoints = checkpoints;
  }

  /**
   * Whether a run of this window writes to the registered org now, from its
   * request until it ends: a checkpoint of it would hold its records half
   * written. `except` is the mark of a run a checkpoint is taken before: its
   * own does not count, and only its own.
   */
  isWritingTo(orgId: string, except?: string): boolean {
    const requestId = this.writingTargets.get(orgId);
    return requestId !== undefined && (except === undefined || except !== ownMarkOf(requestId));
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!AUTOPILOT_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'autopilot:list-objects':
        await this.handleListObjects(msg);
        return true;
      case 'autopilot:count-objects':
        await this.handleCountObjects(msg);
        return true;
      case 'autopilot:scan-schema':
        await this.handleScanSchema(msg);
        return true;
      case 'autopilot:generate-plan':
        await this.handleGeneratePlan(msg);
        return true;
      case 'autopilot:fit-plan':
        await this.handleFitPlan(msg);
        return true;
      case 'autopilot:fit-undo':
        await this.handleFitUndo(msg);
        return true;
      case 'autopilot:execute':
        await this.handleExecute(msg);
        return true;
      case 'autopilot:pause':
        this.handleRunPause(msg, 'pause');
        return true;
      case 'autopilot:resume':
        this.handleRunPause(msg, 'resume');
        return true;
      case 'autopilot:skip-node':
        this.handleSkipNode(msg);
        return true;
      case 'autopilot:compliance-report':
        this.handleComplianceReport(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * Refuse a request the module is not there to serve, under one code the
   * page words in the interface language.
   *
   * The seven paths each sent "Autopilot module is not initialized." as an
   * English notification and nothing else, so a page waiting on the answer
   * — the scan, the plan, the run, the report — kept its spinner until its
   * own timeout: thirty seconds, ten minutes for a run. The request is now
   * answered, and the page shows the refusal where it shows its other
   * errors; a notification beside it would say it twice. Pause, Resume and
   * Skip wait for no answer, and keep the notification, with the code.
   */
  private refuseNotReady(msg: InboundRequest): void {
    sendHandlerError(
      this.deps,
      msg.type,
      'autopilot:error',
      msg,
      new Error(AUTOPILOT_NOT_READY.message),
      { code: AUTOPILOT_NOT_READY.code },
    );
    if (SENT_WITHOUT_WAITING.has(msg.type)) {
      sendNotification(this.deps, 'error', 'Autopilot', AUTOPILOT_NOT_READY.message, {
        code: AUTOPILOT_NOT_READY.code,
      });
    }
  }

  /** Resolve the operation follow-up requests attach to (most recently opened). */
  private resolveCurrentOperation(): AutopilotOperation | undefined {
    return this.currentOperationId !== undefined
      ? this.operations.get(this.currentOperationId)
      : undefined;
  }

  /** Keep the operation map bounded; never evict an in-flight (executing) operation. */
  private evictOldOperations(): void {
    while (this.operations.size > MAX_TRACKED_OPERATIONS) {
      const oldest = this.operations.keys().next();
      if (oldest.done || this.executingOperations.has(oldest.value)) return;
      this.operations.delete(oldest.value);
      if (this.currentOperationId === oldest.value) {
        this.currentOperationId = [...this.operations.keys()].pop();
      }
    }
  }

  /**
   * The object picker's list: the two orgs' global describes, and nothing per
   * object. The first scan the page asked for described and counted every
   * object of the org before the user had picked one.
   */
  private async handleListObjects(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const parsed = validatePayload(
      autopilotListObjectsPayloadSchema,
      msg,
      'autopilot:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const sourceConn = (await getJsforceConnection(
        parsed.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      )) as unknown as AutopilotConnection;
      const targetConn = (await getJsforceConnection(
        parsed.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      )) as unknown as AutopilotConnection;
      const objects = await this.orchestrator.listObjects(
        sourceConn,
        targetConn,
        parsed.includeStandardObjects,
      );
      const response = buildResponse(this.deps, msg, 'autopilot:objects-listed', {
        objects,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} count=${objects.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'autopilot:list-objects', 'autopilot:error', msg, err);
    }
  }

  /**
   * The records of the objects the user picked, counted in the source: a page
   * at a time, as the picker asks. An object the org will not count is left
   * out, and the picker shows no count for it.
   */
  private async handleCountObjects(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const parsed = validatePayload(
      autopilotCountObjectsPayloadSchema,
      msg,
      'autopilot:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const sourceConn = (await getJsforceConnection(
        parsed.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      )) as unknown as AutopilotConnection;
      const counts = await this.orchestrator.countObjects(sourceConn, parsed.objectApiNames);
      const response = buildResponse(this.deps, msg, 'autopilot:objects-counted', {
        counts: Object.fromEntries(counts),
      });
      this.deps.broker.postToWebview(response);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'autopilot:count-objects', 'autopilot:error', msg, err);
    }
  }

  private async handleScanSchema(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const parsed = validatePayload(
      autopilotScanSchemaPayloadSchema,
      msg,
      'autopilot:error',
      this.deps,
    );
    if (!parsed) return;
    const payload = parsed;

    const previousCurrentId = this.currentOperationId;
    const operation: AutopilotOperation = {
      id: msg.id,
      targetOrgId: payload.targetOrgId,
      sourceOrgId: payload.sourceOrgId,
    };
    this.operations.set(msg.id, operation);
    this.currentOperationId = msg.id;
    this.evictOldOperations();

    try {
      const sourceConn = (await getJsforceConnection(
        payload.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      )) as unknown as AutopilotConnection;
      const targetConn = (await getJsforceConnection(
        payload.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      )) as unknown as AutopilotConnection;
      // How far the walk to the parents goes: what the request says, the
      // scanner's bounds — Forge's — otherwise. Unbounded, a plan for two
      // objects held six hundred.
      const scanResult = await this.orchestrator.scanSchemas(sourceConn, targetConn, {
        selectedObjects: payload.selectedObjects,
        includeStandardObjects: payload.includeStandardObjects,
        ...(payload.maxDepth !== undefined ? { maxDepth: payload.maxDepth } : {}),
        ...(payload.maxObjects !== undefined ? { maxObjects: payload.maxObjects } : {}),
        maxRecordsPerObject: this.maxRecordsPerObject(),
      });
      operation.scanResult = scanResult;
      operation.connections = { source: sourceConn, target: targetConn };
      const graph = this.orchestrator.buildGraph(scanResult);
      operation.graph = graph;
      const response = buildResponse(this.deps, msg, 'autopilot:schema-result', { graph });
      this.deps.broker.postToWebview(response);
    } catch (err: unknown) {
      // Roll back the failed operation so the previous healthy one stays current.
      this.operations.delete(msg.id);
      if (this.currentOperationId === msg.id) {
        this.currentOperationId = previousCurrentId;
      }
      sendHandlerError(this.deps, 'autopilot:scan-schema', 'autopilot:error', msg, err);
      sendAutopilotNotice(this.deps, 'AUTOPILOT_SCAN_FAILED', { error: err });
    }
  }

  /**
   * How the source org classifies the fields of a plan's objects: one Tooling
   * request per object. A connection that cannot be had stands every object
   * refused, said by the plan, and the plan is made from the detector alone.
   */
  private async readClassificationOf(
    orgId: string,
    objects: readonly string[],
  ): Promise<OrgClassificationRead> {
    try {
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      return await readOrgClassification(toolingReadOf(conn), objects);
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      return {
        requests: 0,
        objects: new Map(objects.map((o) => [o, { fields: new Map(), refused: message }])),
      };
    }
  }

  private async handleGeneratePlan(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const operation = this.resolveCurrentOperation();
    if (!operation?.graph) {
      sendAutopilotNotice(this.deps, 'AUTOPILOT_NO_SCAN');
      return;
    }
    const parsed = validatePayload(
      autopilotGeneratePlanPayloadSchema,
      msg,
      'autopilot:error',
      this.deps,
    );
    if (!parsed) return;
    const payload = parsed;

    try {
      // The personal fields the detector names, whenever the framework
      // anonymizes: the panel has no AI scan to hand the profile, and with
      // none a GDPR plan anonymized nothing. With them, those the source org
      // classifies as personal in Setup, read for the plan's objects only.
      const classification =
        payload.complianceFramework !== 'none' && operation.scanResult
          ? await this.readClassificationOf(operation.sourceOrgId, [
              ...operation.scanResult.objectDescribes.keys(),
            ])
          : undefined;
      // What the target requires of the objects that point at each other: the
      // run writes them by it, so the plan lists them by it.
      const targetFields = this.targetFieldsOf(operation, Date.now() + LIMITS_TIMEOUT_MS);
      const cycleLookupsOf = await lookupsOfCycles(operation.graph, async (objectApiName) =>
        describedLookups(await targetFields(objectApiName)),
      );
      const detector = this.deps.infraServices?.piiDetector ?? new PIIDetector();
      const everything = payload.complianceFramework === 'every_personal_field';
      const describes = operation.scanResult?.objectDescribes;
      const anonymizes = payload.complianceFramework !== 'none' && describes !== undefined;
      const detected = anonymizes
        ? detectPersonalFields(detector, describes, classification?.objects, everything)
        : [];
      // Those it copies as they are, said: a run that anonymizes everything
      // unticks all but those that say what the person chose.
      const checkboxesCopied = anonymizes
        ? copiedCheckboxesOf(detector, describes, classification?.objects, everything)
        : [];
      const { profile, rules } = this.orchestrator.buildCompliance(
        payload.complianceFramework,
        [],
        detected,
      );
      operation.profile = profile;
      operation.rules = rules;
      const orchestrator = this.orchestrator;
      /**
       * The plan of a graph under the framework, each wave in the order the
       * run writes it, with what it says of the fields it copies.
       */
      const planOf = (
        graph: AutopilotGraph,
        scope: AutopilotPlanScope | undefined,
      ): ExecutionPlan =>
        withCopiedCheckboxes(
          withClassificationRefusals(
            planInWriteOrder(
              orchestrator.generatePlan(graph, payload.complianceFramework, rules, scope),
              graph.edges,
              cycleLookupsOf,
            ),
            classification,
            describes,
          ),
          checkboxesCopied,
        );
      operation.plan = planOf(operation.graph, operation.scanResult?.scope);
      // A fit in place stays: the same records, planned under this framework.
      if (operation.fit) {
        operation.fit = {
          ...operation.fit,
          plan: planOf(operation.fit.graph, operation.fit.scan.scope),
        };
      }
      await this.sendPlanReady(msg, operation);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'autopilot:generate-plan', 'autopilot:error', msg, err);
      sendAutopilotNotice(this.deps, 'AUTOPILOT_PLAN_FAILED', { error: err });
    }
  }

  /**
   * Answer a request with the plan under review, and what it comes to against
   * the target. A plan made since answers its own request: this one is
   * dropped, or the page would show a plan the run no longer holds.
   *
   * @param storage - The target's `/limits`, when the request has just read them.
   * @param fitNotApplied - What a fit came to when it fitted nothing.
   */
  private async sendPlanReady(
    msg: InboundRequest,
    operation: AutopilotOperation,
    storage?: DataStorage | { unread: string },
    fitNotApplied?: AutopilotFitReport,
  ): Promise<void> {
    const { plan, graph } = operation.fit ?? operation;
    const scanResult = operation.fit?.scan ?? operation.scanResult;
    if (!plan || !graph) return;
    const requiring = this.requiredInTargetOf(operation, plan, graph, scanResult).catch(
      (err: unknown) => {
        this.deps.log(
          `[WARN] ${msg.type}: the fields only the target requires could not be listed ` +
            `(${extractErrorMessage(err)})`,
        );
        return undefined;
      },
    );
    const leftOut = scanResult
      ? await this.leftOutOfThePlan(operation, plan, scanResult)
      : undefined;
    const notWritten = leftOut ? rowsNotWritten(leftOut) : new Map<string, number>();
    // What the plan comes to is said beside it, never in its place: a plan
    // whose figures could not be told is shown without them.
    const gateOf = async (): Promise<AutopilotPlanWriteGate | undefined> => {
      // The requests that read took of the source are among those it says.
      await requiring;
      try {
        return scanResult
          ? await this.planWriteGate(
              operation,
              autopilotWritePlan(
                plan,
                scanResult.recordCounts,
                scanResult.personAccounts,
                notWritten,
              ),
              storage ?? (await this.readTargetDataStorage(operation.targetOrgId)),
            )
          : undefined;
      } catch (err: unknown) {
        this.deps.log(
          `[WARN] ${msg.type}: what the plan comes to against the target could not be told ` +
            `(${extractErrorMessage(err)})`,
        );
        return undefined;
      }
    };
    // And the target's rules that may refuse its inserts, read beside it, and
    // never in its place either.
    const [
      writeGate,
      requiredInTarget,
      oneLineTexts,
      validationRules,
      duplicateRules,
      earlierRuns,
    ] = await Promise.all([
      gateOf(),
      requiring,
      this.oneLineTextsOf(operation).catch((err: unknown) => {
        this.deps.log(
          `[WARN] ${msg.type}: the one-line texts of the plan could not be listed ` +
            `(${extractErrorMessage(err)})`,
        );
        return undefined;
      }),
      this.planValidationRules(operation, plan, scanResult).catch((err: unknown) => {
        this.deps.log(
          `[WARN] ${msg.type}: the target's validation rules could not be listed ` +
            `(${extractErrorMessage(err)})`,
        );
        return undefined;
      }),
      this.planDuplicateRules(operation, plan, scanResult).catch((err: unknown) => {
        this.deps.log(
          `[WARN] ${msg.type}: the target's duplicate rules could not be listed ` +
            `(${extractErrorMessage(err)})`,
        );
        return undefined;
      }),
      // And the copies the last run between the two orgs left of what this
      // one writes, which its run asks about, or that it cannot be told.
      this.planEarlierCopies(msg, operation, plan, scanResult),
    ]);
    if ((operation.fit ?? operation).plan !== plan) return;
    const said = withoutRowsNotWritten({ plan, graph }, notWritten);
    const leftToThePlatform = leftOut ? leftToThePlatformByObject(leftOut) : [];
    const response = buildResponse(this.deps, msg, 'autopilot:plan-ready', {
      plan: { ...said.plan, estimatedApiCalls: expectedRequestsOf(plan, writeGate) },
      graph: withPersonalFields(
        said.graph,
        operation.profile?.autoDetectedPII ?? [],
        operation.rules ?? [],
      ),
      ...(leftOut && leftOut.count > 0 ? { emailRelationsWithoutAddress: leftOut.count } : {}),
      ...(leftOut && leftOut.tiedToNobody.size > 0
        ? { emailRelationsUntied: leftOut.tiedToNobody.size }
        : {}),
      ...(leftOut?.mayBeUntied !== undefined
        ? { emailRelationsMayBeUntied: leftOut.mayBeUntied }
        : {}),
      ...(leftToThePlatform.length > 0 ? { leftToThePlatform } : {}),
      ...(writeGate ? { writeGate } : {}),
      ...requiredInTarget,
      ...(validationRules ? { validationRules } : {}),
      ...(duplicateRules ? { duplicateRules } : {}),
      ...earlierRuns,
      ...(oneLineTexts ? { oneLineTexts } : {}),
      ...(fitNotApplied ? { fitNotApplied } : {}),
    });
    this.deps.broker.postToWebview(response);
  }

  /**
   * What a run of the plan under review reads its texts of one line for, when
   * its framework anonymizes every personal field: the fields, whose names it
   * reads first and the requests that takes of the source, which is not asked.
   * The target is, for the fields it takes: one it lacks, or holds unique, is
   * no text the run reads, and Review said it was.
   */
  private async oneLineTextsOf(
    operation: AutopilotOperation,
  ): Promise<AutopilotOneLineTexts | undefined> {
    const plan = operation.fit?.plan ?? operation.plan;
    const scan = operation.fit?.scan ?? operation.scanResult;
    const { rules } = operation;
    if (plan?.complianceFramework !== 'every_personal_field' || !scan || !rules) return undefined;
    const { fieldInfosOf, plannedOneLineTexts } =
      await import('../../modules/autopilot/oneLineTexts.js');
    const source = operation.connections?.source;
    // For all of them together: the plan waits on no target that does not answer.
    const targetFieldsOf = this.targetFieldsOf(operation, Date.now() + LIMITS_TIMEOUT_MS);
    const targetFields = async (
      objectApiName: string,
    ): Promise<readonly FieldInfo[] | undefined> => {
      const fields = await targetFieldsOf(objectApiName).catch(() => undefined);
      return fields && fieldInfosOf(fields);
    };
    return plannedOneLineTexts({
      objects: objectsThePlanWrites(plan),
      describes: scan.objectDescribes,
      rules,
      recordCounts: scan.recordCounts,
      parentIds: scan.parentIds,
      personAccounts: scan.personAccounts,
      targetFields,
      ...(source ? { countSource: async (soql) => (await source.query(soql)).totalSize } : {}),
    });
  }

  /**
   * The target's fields of an object, described once for the plans of
   * `operation`: refused, the target is asked again by the next plan, and
   * what it says is named in the log.
   *
   * @param until - When a describe not answered is given up, for all of them together.
   */
  private targetFieldsOf(
    operation: AutopilotOperation,
    until: number,
  ): (objectApiName: string) => Promise<readonly FieldDescribeResult[]> {
    const described = (operation.targetFields ??= new Map());
    const target = operation.connections?.target;
    return async (objectApiName) => {
      const held = described.get(objectApiName);
      if (held) return held;
      if (!target) throw new Error('the scan kept no connection to the target');
      const reading = new TimeoutManager(Math.max(1, until - Date.now()))
        .withTimeout('autopilot:target-fields', () => target.describe(objectApiName))
        .then(({ fields, recordTypeInfos }) => {
          (operation.targetRecordTypes ??= new Map()).set(
            objectApiName,
            parseRecordTypeInfos(recordTypeInfos),
          );
          return fields;
        })
        .catch((err: unknown) => {
          described.delete(objectApiName);
          this.deps.log(
            `[WARN] the target would not describe ${objectApiName}: its one-line texts are ` +
              `listed, and its cycle ordered, as the source describes them, and the fields it ` +
              `requires are not told ` +
              `(${extractErrorMessage(err)})`,
          );
          throw err;
        });
      described.set(objectApiName, reading);
      return reading;
    };
  }

  /**
   * The fields the target requires that a run of `plan` does not write, and
   * the records that stay out for them, those under a refused one read from
   * the source. A plan of 1,287 records named none, and its run wrote 2. And
   * the picklist values of its records the target does not take, which the run
   * leaves out.
   */
  private async requiredInTargetOf(
    operation: AutopilotOperation,
    plan: ExecutionPlan,
    graph: AutopilotGraph,
    scan: SchemaScanResult | undefined,
  ): Promise<
    | { requiredInTarget?: AutopilotPlanRequiredFields; picklistValues?: AutopilotPlanPicklists }
    | undefined
  > {
    const source = operation.connections?.source;
    if (!source || !scan) return undefined;
    const { readRequiredInTarget } = await import('../../modules/autopilot/requiredInTarget.js');
    const until = Date.now() + AUTOMATION_TIMEOUT_MS;
    const within = <T>(read: () => Promise<T>): Promise<T> =>
      new TimeoutManager(Math.max(1, until - Date.now())).withTimeout(
        'autopilot:required-fields',
        read,
      );
    const targetFields = this.targetFieldsOf(operation, until);
    const { list, picklists, requests, picklistRequests } = await readRequiredInTarget(
      {
        targetFields,
        picklists: await this.planPicklistReadsOf(operation, plan, targetFields, within),
        source: {
          query: (soql) => within(() => source.query(soql)),
          queryMore: (url) =>
            within(async () => {
              if (!source.queryMore) throw new Error('the source gave no way to its next page');
              return source.queryMore(url);
            }),
        },
      },
      { plan, graph, scan, rules: operation.rules ?? [] },
    );
    operation.requiredRequests = (operation.requiredRequests ?? 0) + requests + picklistRequests;
    return {
      ...(list.fields.length > 0 || list.notRead ? { requiredInTarget: list } : {}),
      ...(picklists && (picklists.changes.length > 0 || picklists.notRead)
        ? { picklistValues: picklists }
        : {}),
    };
  }

  /**
   * The rows a run of `plan` reads and does not write, which its scan counted
   * among the records to write: the relations of emails for want of an address
   * or tied to nobody, and what it leaves to the platform. Counted once for the
   * plan's scan and rules, in the source, as the target describes its emails
   * and answers of whom they name. None where the source would not say, which
   * the log names: the next that asks of the relations asks again.
   */
  private leftOutOfThePlan(
    operation: AutopilotOperation,
    plan: ExecutionPlan,
    scan: SchemaScanResult,
  ): Promise<RowsLeftOutOfThePlan> {
    const { connections, rules = [], leftOutOfThePlan: held } = operation;
    if (held?.scan === scan && held.rules === rules) return held.counted;
    if (!connections) {
      return Promise.resolve({
        ...{ count: 0, requests: 0, lists: [], tiedToNobody: new Set() },
        ...{ ofThePlatform: [], platformRequests: 0 },
      });
    }
    const { source, target } = connections;
    const until = Date.now() + AUTOMATION_TIMEOUT_MS;
    const within = <T>(read: () => Promise<T>): Promise<T> =>
      new TimeoutManager(Math.max(1, until - Date.now())).withTimeout(
        'autopilot:email-relations',
        read,
      );
    const counting = rowsLeftOutOfThePlan(
      {
        targetFields: this.targetFieldsOf(operation, until),
        queryTarget: async (soql) => (await within(() => target.query(soql))).records,
        source: {
          query: (soql) => within(() => source.query(soql)),
          queryMore: (url) =>
            within(async () => {
              if (!source.queryMore) throw new Error('the source gave no way to its next page');
              return source.queryMore(url);
            }),
        },
      },
      { plan, scan, rules },
    ).then((counted) => {
      operation.requiredRequests =
        (operation.requiredRequests ?? 0) + counted.requests + counted.platformRequests;
      if (counted.unread !== undefined) {
        operation.leftOutOfThePlan = undefined;
        this.deps.log(
          `[WARN] the email relations a run leaves out for want of an address could not be ` +
            `counted, and stay among the records of its plan (${counted.unread})`,
        );
      }
      return counted;
    });
    operation.leftOutOfThePlan = { scan, rules, counted: counting };
    return counting;
  }

  /**
   * What the picklist values of a plan are checked through: the record types
   * of its two orgs, matched, and what each of the target's allows.
   */
  private async planPicklistReadsOf(
    operation: AutopilotOperation,
    plan: ExecutionPlan,
    targetFields: (objectApiName: string) => Promise<readonly FieldDescribeResult[]>,
    within: <T>(read: () => Promise<T>) => Promise<T>,
  ): Promise<PlanPicklistReads> {
    const { targetOrgId, connections } = operation;
    const [{ matchRecordTypes }, { readRecordTypePicklists }] = await Promise.all([
      import('../../modules/autopilot/autopilotRecordTypes.js'),
      import('../../core/metadata/recordTypePicklists.js'),
    ]);
    return {
      recordTypeMappings: async () => {
        if (!connections) return [];
        const { source, target } = connections;
        const { mappings } = await matchRecordTypes(
          objectsThePlanWrites(plan),
          async (soql) => (await within(() => source.query(soql))).records,
          async (soql) => (await within(() => target.query(soql))).records,
        );
        return mappings;
      },
      recordTypePicklists: async (objectApiName, recordTypeId) => {
        const conn = await getJsforceConnection(
          targetOrgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        return within(() => readRecordTypePicklists(conn, objectApiName, recordTypeId));
      },
      // From the describe the plan's fields are read of: no request of its own.
      describeRecordTypes: async (objectApiName) => {
        await targetFields(objectApiName);
        return operation.targetRecordTypes?.get(objectApiName) ?? [];
      },
    };
  }

  /** The requests a run of `writePlan` sends for what the target's record types allow of its lists. */
  private async picklistReadsOf(
    operation: AutopilotOperation,
    writePlan: Pick<WritePlan, 'objects'>,
  ): Promise<number> {
    const { picklistReadsOf } = await import('../../modules/autopilot/planPicklists.js');
    const fieldsOf = this.targetFieldsOf(operation, Date.now() + LIMITS_TIMEOUT_MS);
    return picklistReadsOf(writePlan.objects, async (objectApiName) => ({
      fields: await fieldsOf(objectApiName),
      recordTypes: (operation.targetRecordTypes?.get(objectApiName) ?? []).filter(
        ({ master }) => !master,
      ).length,
    }));
  }

  /**
   * The target's active validation rules on the objects of `plan` that hold
   * records, as its Review lists them: those that may refuse its inserts, and
   * whether the user the run writes as holds what lifts each. Read once for
   * the objects of the plan fits start from, and narrowed to `plan`'s. Never
   * evaluated, and never refuses a plan: what the target would not say is
   * said. A plan of six records said nothing of a rule, and its run wrote none.
   */
  private async planValidationRules(
    operation: AutopilotOperation,
    plan: ExecutionPlan,
    scanResult: SchemaScanResult | undefined,
  ): Promise<AutopilotPlanValidationRules | undefined> {
    const from = operation.scanResult;
    if (!operation.plan || !from || !scanResult) return undefined;
    const rules = await import('../../modules/autopilot/autopilotValidationRules.js');
    const planned = operation.plan;
    const reading = (operation.validationRules ??= this.readPlanRules(
      operation.targetOrgId,
      objectsHolding(planned, from.recordCounts),
    ).then((list) =>
      // What a mute of the run would lift of them, for Review to say once it
      // is ticked: planned as the run plans it, nothing assigned.
      rules.withLiftsIfMuted(list, async () => {
        const read = await this.readTargetAutomation(operation.targetOrgId, planned);
        return (await this.planMute(operation.targetOrgId, read)).plan?.alsoLifts;
      }),
    ));
    const list = await reading;
    // A list the target would not give is asked again with the next plan.
    if (list.unread !== undefined && operation.validationRules === reading) {
      operation.validationRules = undefined;
    }
    return rules.planValidationRulesFor(list, objectsHolding(plan, scanResult.recordCounts));
  }

  /**
   * The target's active duplicate rules on the objects of `plan` that hold
   * records, as its Review names them: one that reports leaves duplicate
   * record sets no run takes back. What the target would not say is said.
   */
  private async planDuplicateRules(
    operation: AutopilotOperation,
    plan: ExecutionPlan,
    scanResult: SchemaScanResult | undefined,
  ): Promise<AutopilotPlanDuplicateRules | undefined> {
    const holding = objectsHolding(plan, scanResult?.recordCounts ?? new Map());
    if (holding.length === 0) return undefined;
    const [{ duplicateRulesFor }, list] = await Promise.all([
      import('../../modules/autopilot/autopilotDuplicateRules.js'),
      this.duplicateRulesOf(operation),
    ]);
    return duplicateRulesFor(list, holding);
  }

  /**
   * The same rules on every object of the plan fits start from: asked of the
   * target once, and again with the next plan when it refused.
   */
  private async duplicateRulesOf(
    operation: AutopilotOperation,
  ): Promise<AutopilotPlanDuplicateRules> {
    const held = await operation.duplicateRules;
    if (held && held.unread === undefined) return held;
    return (operation.duplicateRules = this.readDuplicateRulesOf(operation));
  }

  /** One query of the target's active duplicate rules, or why it could not be sent. */
  private async readDuplicateRulesOf({
    targetOrgId,
    plan,
  }: AutopilotOperation): Promise<AutopilotPlanDuplicateRules> {
    try {
      const { readDuplicateRules } =
        await import('../../modules/autopilot/autopilotDuplicateRules.js');
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return await new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout(
        'autopilot:duplicate-rules',
        () => readDuplicateRules(conn, plan ? objectsThePlanWrites(plan) : []),
      );
    } catch (err: unknown) {
      return { objects: [], unread: extractErrorMessage(err) };
    }
  }

  /** The rules of `objects` read over the target, or why they could not be. */
  private async readPlanRules(
    targetOrgId: string,
    objects: readonly string[],
  ): Promise<AutopilotPlanValidationRules> {
    try {
      const { planRulesReadsOver, readPlanValidationRules } =
        await import('../../modules/autopilot/autopilotValidationRules.js');
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return await new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout(
        'autopilot:validation-rules',
        () => readPlanValidationRules(planRulesReadsOver(conn), objects),
      );
    } catch (err: unknown) {
      return { rules: [], unread: extractErrorMessage(err) };
    }
  }

  /**
   * What the last run between the two orgs left in the target of what a plan
   * writes, and what of the runs could not be read; a plan it could not be
   * told of is shown without it.
   */
  private async planEarlierCopies(
    msg: InboundRequest,
    operation: AutopilotOperation,
    plan: Pick<ExecutionPlan, 'waves'>,
    scan: SchemaScanResult | undefined,
  ): Promise<EarlierRunsTold> {
    if (!scan) return {};
    try {
      const objects = objectsHolding(plan, scan.recordCounts).map((objectApiName) => ({
        objectApiName,
        rows: scan.recordCounts.get(objectApiName) ?? 0,
      }));
      return await this.again.copiesOf(operation, { objects, scan });
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] ${msg.type}: whether an earlier run left copies of these records could not be ` +
          `told (${extractErrorMessage(err)})`,
      );
      return {};
    }
  }

  /**
   * What a plan comes to against the target's storage and API requests, as
   * its gate would judge them; a checkpoint taken first counts with the run's
   * requests, as it does there. And its reads of the source against what the
   * source has left, beside what the scan and the fit read of it: Review said
   * nothing of the source, which the run reads every record of. Never
   * refuses a plan: what an org would not say is said.
   */
  private async planWriteGate(
    operation: AutopilotOperation,
    writePlan: WritePlan,
    storage: DataStorage | { unread: string },
    checkpoint?: AutopilotCheckpointFirst['estimate'],
  ): Promise<AutopilotPlanWriteGate> {
    const { targetOrgId, sourceOrgId } = operation;
    const [api, source] = await Promise.all([
      autopilotApiCheck(writePlan, storage, () => this.readApiBudgetOf(targetOrgId), checkpoint, {
        readBack: autopilotReadBackOf(writePlan),
        picklistReads: await this.picklistReadsOf(operation, writePlan),
      }),
      writePlan.totalRows > 0
        ? autopilotSourceApiCheck(
            writePlan,
            () => this.readApiBudgetOf(sourceOrgId),
            (await this.oneLineTextsOf(operation))?.requests,
          )
        : undefined,
    ]);
    const readBefore = this.sourceReadBefore(operation);
    return planWriteGateOf(
      writePlan,
      storageCheckOf(writePlan, storage),
      api,
      source && {
        org: orgDisplayName(this.deps.orgManager.getOrg(sourceOrgId), sourceOrgId),
        check: source,
        ...(readBefore ? { readBefore } : {}),
      },
    );
  }

  /**
   * What the scan and the fit of the plan under review read of the source,
   * before any gate: the scan's of the plan it was made from, which a fit
   * leaves as it was, and with them those that counted what a field only the
   * target requires leaves out.
   */
  private sourceReadBefore({
    scanResult,
    fit,
    requiredRequests = 0,
  }: Pick<AutopilotOperation, 'scanResult' | 'fit' | 'requiredRequests'>):
    | { scan?: number; fit?: number }
    | undefined {
    return sourceReadBeforeOf((scanResult?.sourceRequests ?? 0) + requiredRequests, fit?.report);
  }

  /** Refuse a fit: the plan under review stays as it was. */
  private refuseFit(
    msg: InboundRequest,
    code: string,
    words: string,
    extraPayload?: Record<string, unknown>,
  ): void {
    sendHandlerError(this.deps, msg.type, 'autopilot:error', msg, new Error(words), {
      code,
      ...(extraPayload ? { extraPayload } : {}),
    });
  }

  /**
   * Fit the plan under review to what its target has left, as a person asked:
   * always from the plan as it was made, never from a fit of it. Nothing is
   * written and nothing assigned or taken: what still runs is computed from
   * the mute's plan, and the run's gate meets the plan fitted as any plan,
   * `/limits` read again. A read the source refuses is said, and leaves the
   * plan as it was: nothing is chosen from what was not read.
   */
  private async handleFitPlan(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const { orchestrator } = this;
    if (!orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const parsed = validatePayload(
      autopilotFitPlanPayloadSchema,
      msg,
      'autopilot:error',
      this.deps,
    );
    if (!parsed) return;
    const operation = this.resolveCurrentOperation();
    const { plan, graph, rules, scanResult } = operation ?? {};
    if (!operation || !plan || !graph || !rules || !scanResult) {
      this.refuseFit(
        msg,
        AUTOPILOT_FIT_CODES.NO_PLAN,
        'No execution plan available. Run generate-plan first.',
      );
      return;
    }
    const { targetOrgId } = operation;
    if (this.writingTargets.has(targetOrgId)) {
      this.refuseFit(msg, AUTOPILOT_RUNNING.code, AUTOPILOT_RUNNING.message);
      return;
    }
    try {
      // The read the run's gate makes, and the mute's plan from it, nothing
      // assigned. A mute the run will be refused says so at Run: here, what
      // it would have kept quiet is counted.
      const read = await this.readTargetAutomation(targetOrgId, plan);
      const mute =
        parsed.muteAutomation === true
          ? await this.planMute(targetOrgId, read).catch((err: unknown) => {
              if (isMuteRefusedError(err)) return undefined;
              throw err;
            })
          : undefined;
      const storage = await this.readTargetDataStorage(targetOrgId);
      // The checkpoint the run takes first spends requests a fit leaves room
      // for, or the plan fitted would meet the gate's refusal again. One that
      // cannot be scoped refuses the run at Run, whatever is fitted.
      const scoped =
        parsed.checkpointFirst !== undefined
          ? await this.checkpointFirstOf(
              msg,
              targetOrgId,
              plan,
              parsed.checkpointFirst,
              { read, ...(mute ? { mute } : {}) },
              new AbortController().signal,
            )
          : undefined;
      const budget = fitBudgetOf({
        storage,
        ...(parsed.mode.withinMB !== undefined ? { withinMB: parsed.mode.withinMB } : {}),
        // A target that would not say its storage — a Standard User's
        // `/limits` leave it out — still has its daily requests read on
        // their own, as the run's gate and the command line read them:
        // fitted to the MB asked alone, a plan kept past them was refused
        // at Run for its requests.
        api:
          'unread' in storage
            ? await this.readApiBudgetOf(targetOrgId).catch((err: unknown) => ({
                unread: extractErrorMessage(err),
              }))
            : (storage.dailyApiRequests ?? { unread: "the target's /limits did not list them" }),
        otherRequests: checkpointPartOf(
          scoped && 'estimate' in scoped ? scoped.estimate : undefined,
        ),
      });
      if ('unread' in budget) {
        this.refuseFit(
          msg,
          AUTOPILOT_FIT_CODES.STORAGE_UNREAD,
          `The plan cannot be fitted: the target's data storage left could not be read (${budget.unread}). ` +
            'Give the most MB it may use to fit it to that.',
          { reason: budget.unread },
        );
        return;
      }
      const sourceConn = (await getJsforceConnection(
        operation.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      )) as unknown as AutopilotConnection;
      const targetConn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const { lists } = await this.leftOutOfThePlan(operation, plan, scanResult);
      let answer: AutopilotPlanFit;
      try {
        answer = await orchestrator.fitPlan(sourceConn, {
          scan: scanResult,
          graph,
          plan,
          rules,
          mode: parsed.mode,
          budget,
          automation: read,
          addressListsLeftOut: lists,
          ...(mute?.plan ? { mutePlan: mute.plan } : {}),
          describeLookups: async (objectApiName) =>
            describedLookups((await targetConn.describe(objectApiName)).fields),
        });
      } catch (err: unknown) {
        const reason = extractErrorMessage(err);
        this.refuseFit(
          msg,
          AUTOPILOT_FIT_CODES.READ_REFUSED,
          `The plan could not be fitted: the source refused a read of it (${reason}).`,
          { reason },
        );
        return;
      }
      // What was read may no longer be what is under review: a plan made for
      // another framework, another scan, or a run started meanwhile.
      if (
        operation.plan !== plan ||
        this.currentOperationId !== operation.id ||
        this.writingTargets.has(targetOrgId)
      ) {
        this.refuseFit(
          msg,
          AUTOPILOT_FIT_CODES.STALE,
          'The plan changed while it was fitted: fit it again.',
        );
        return;
      }
      if (answer.fitted) {
        operation.fit = { ...answer.fitted, report: answer.report };
        await this.sendPlanReady(msg, operation, storage);
        return;
      }
      // Fitting as it stands, the plan needs no fit: an earlier one is undone.
      if (answer.report.cannotFit === undefined) operation.fit = undefined;
      await this.sendPlanReady(msg, operation, storage, answer.report);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'autopilot:fit-plan', 'autopilot:error', msg, err);
    }
  }

  /** Back to the plan a fit started from, which the operation kept. */
  private async handleFitUndo(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const operation = this.resolveCurrentOperation();
    if (!operation?.plan) {
      this.refuseFit(
        msg,
        AUTOPILOT_FIT_CODES.NO_PLAN,
        'No execution plan available. Run generate-plan first.',
      );
      return;
    }
    if (this.writingTargets.has(operation.targetOrgId)) {
      this.refuseFit(msg, AUTOPILOT_RUNNING.code, AUTOPILOT_RUNNING.message);
      return;
    }
    operation.fit = undefined;
    try {
      await this.sendPlanReady(msg, operation);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'autopilot:fit-undo', 'autopilot:error', msg, err);
    }
  }

  private async handleExecute(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const operation = this.resolveCurrentOperation();
    if (!operation?.plan || !operation.graph || !operation.rules || !operation.scanResult) {
      sendAutopilotNotice(this.deps, 'AUTOPILOT_NO_PLAN');
      return;
    }
    const parsed = validatePayload(
      autopilotExecutePayloadSchema,
      msg,
      'autopilot:error',
      this.deps,
    );
    if (!parsed) return;
    const payload = parsed;

    // Capture per-operation state in locals: a concurrent scan/plan request
    // must not be able to swap this operation's data while executePlan is
    // awaited. The plan under review is what runs: the one fitted, if any.
    const { rules, fit } = operation;
    const plan = fit?.plan ?? operation.plan;
    const graph = fit?.graph ?? operation.graph;
    const scanResult = fit?.scan ?? operation.scanResult;

    // The page draws its orgs from its own pickers: changed since the scan, it
    // named one org over a button that writes to another.
    if (
      (payload.targetOrgId !== undefined && payload.targetOrgId !== operation.targetOrgId) ||
      (payload.sourceOrgId !== undefined && payload.sourceOrgId !== operation.sourceOrgId)
    ) {
      sendHandlerError(
        this.deps,
        'autopilot:execute',
        'autopilot:error',
        msg,
        new Error(AUTOPILOT_ORGS_CHANGED.message),
        { code: AUTOPILOT_ORGS_CHANGED.code },
      );
      return;
    }

    // Production guard check on the target org — same policy as sync/seed
    // runs. The guard instance comes from backgroundComposition and reaches
    // this handler via infraServices (same wiring as SyncOpsHandler). The
    // tier is resolved from the target org captured at scan time. Covers
    // every insert below: executePlan is the only path that writes. Without
    // the guard nothing is written.
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      recordWriteRun(this.deps, {
        action: 'autopilot_execute',
        module: 'autopilot',
        operationId: msg.id,
        orgId: operation.targetOrgId,
        outcome: 'stopped',
        code: PRODUCTION_GUARD_MISSING.code,
      });
      // The page says it in the interface language by its code. No
      // notification beside it: one said the same refusal in English.
      sendHandlerError(
        this.deps,
        'autopilot:execute',
        'autopilot:error',
        msg,
        new Error(PRODUCTION_GUARD_MISSING.message),
        { code: PRODUCTION_GUARD_MISSING.code },
      );
      return;
    }
    // One run at a time on a target, claimed before the guard is asked.
    if (this.writingTargets.has(operation.targetOrgId)) {
      sendHandlerError(
        this.deps,
        'autopilot:execute',
        'autopilot:error',
        msg,
        new Error(AUTOPILOT_RUNNING.message),
        { code: AUTOPILOT_RUNNING.code },
      );
      return;
    }
    this.writingTargets.set(operation.targetOrgId, msg.id);
    try {
      await this.executeRun(
        msg,
        operation,
        { plan, graph, rules, scanResult, ...(fit ? { fit } : {}) },
        payload,
        guard,
      );
    } finally {
      this.writingTargets.delete(operation.targetOrgId);
    }
  }

  /** The run of `autopilot:execute` once nothing refused it before its guard. */
  private async executeRun(
    msg: InboundRequest,
    operation: AutopilotOperation,
    {
      plan,
      graph,
      rules,
      scanResult,
      fit,
    }: {
      plan: ExecutionPlan;
      graph: AutopilotGraph;
      rules: AutopilotAnonymizationRule[];
      scanResult: SchemaScanResult;
      fit?: OperationFit;
    },
    payload: {
      grappeThreshold?: number;
      keepContactPoints?: boolean;
      muteAutomation?: boolean;
      checkpointFirst?: RunCheckpointRequest;
    },
    guard: ProductionGuard,
  ): Promise<void> {
    if (!this.orchestrator) return;
    // The run's stop. `execution:abort` with this request's id reaches it
    // through the registry: the page's Stop sends it, and Live Operations'
    // Cancel. Registered before the guard is asked, so a stop sent while the
    // confirmation waits is not lost: the run then writes nothing.
    const abortController = new AbortController();
    let settle: (err?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (err) => (err === undefined ? resolve() : reject(err));
    });
    // The registry attaches its own handlers; this keeps a host with none
    // from an unhandled rejection.
    tracked.catch(() => {});
    this.registry?.register(msg.id, 'autopilot', 'Autopilot run', tracked, abortController);

    const leftOut = await this.leftOutOfThePlan(operation, plan, scanResult);
    const notWritten = rowsNotWritten(leftOut);
    /** The records it sets out to write. */
    const totalRecords =
      Array.from(scanResult.recordCounts.values()).reduce((s, c) => s + c, 0) - rowsIn(notWritten);
    /** What the audit trail keeps of the fit the plan came from, when it was fitted. */
    const auditFit = fit
      ? autopilotAuditFitOf(
          fit.report,
          totalRecords,
          [...(operation.scanResult?.recordCounts.values() ?? [])].reduce((s, c) => s + c, 0),
        )
      : undefined;

    const targetOrg = this.deps.orgManager.getOrg(operation.targetOrgId);
    const guardRequest = {
      orgId: operation.targetOrgId,
      orgTier: guardTierOf(targetOrg),
      operation: 'insert' as const,
      objectName: plan.waves[0]?.objects[0] ?? 'AutopilotData',
      recordCount: totalRecords,
      module: 'autopilot',
    };
    const { check, decision } = await consultProductionGuard(guard, guardRequest);
    // What the run carries to the audit trail when it ends.
    const guardDecision = decision;
    if (decision === 'refused' || decision === 'declined') {
      recordWriteRun(this.deps, {
        action: 'autopilot_execute',
        module: 'autopilot',
        operationId: msg.id,
        orgId: operation.targetOrgId,
        outcome: 'stopped',
        guard: decision,
        ...(auditFit ? { fit: auditFit } : {}),
      });
    }
    // Each with the code every write path is stopped with: the page says it
    // in the interface language by it, where these messages are English. No
    // notification beside it: one carried the same refusal, in English, next
    // to the page's translated error.
    if (decision === 'refused') {
      const refusal = guardBlockedError(check.blockedReason ?? check.impactSummary);
      sendHandlerError(this.deps, 'autopilot:execute', 'autopilot:error', msg, refusal, {
        code: GUARD_REFUSAL.blocked,
      });
      // Settled, or the registry lists it as running for the session.
      settle(refusal);
      return;
    }
    // Production Guard's question, which every write to a production org is
    // asked and no setting turns off: the user's explicit consent.
    if (decision === 'declined') {
      const message = 'Operation cancelled by user (confirmation declined).';
      sendHandlerError(this.deps, 'autopilot:execute', 'autopilot:error', msg, new Error(message), {
        code: GUARD_REFUSAL.declined,
      });
      settle(new Error(message));
      return;
    }

    // The plan's records against the setting, the target's data storage and
    // the emails its flows send for them, as Forge's gate holds a clone:
    // refused past the storage, asked about past the setting, near the
    // storage or past a daily email limit, before anything is written. A
    // person account is sized at 4 KB, as Salesforce counts it.
    const writePlan = autopilotWritePlan(
      plan,
      scanResult.recordCounts,
      scanResult.personAccounts,
      notWritten,
    );
    // Asked to mute, the run plans it from what the target runs on the
    // objects the plan writes, and its gate counts the emails of what still
    // runs; refused on a production org or for a user who cannot assign, it
    // writes nothing. The lease is taken before its first write, below.
    let mute: RunMute | undefined;
    /** What the target runs on the objects the plan writes, read once for the mute and the checkpoint. */
    let read: ForgeTargetAutomation | { unread: string } | undefined;
    if (payload.muteAutomation === true) {
      try {
        ({ mute, read } = await this.runMute(operation.targetOrgId, plan));
      } catch (err: unknown) {
        if (!isMuteRefusedError(err)) throw err;
        recordWriteRun(this.deps, {
          action: 'autopilot_execute',
          module: 'autopilot',
          operationId: msg.id,
          orgId: operation.targetOrgId,
          outcome: 'stopped',
          guard: guardDecision,
          ...(auditFit ? { fit: auditFit } : {}),
          code: err.code,
        });
        sendHandlerError(this.deps, 'autopilot:execute', 'autopilot:error', msg, err, {
          code: err.code,
        });
        settle(err);
        return;
      }
    }
    // Asked to take a checkpoint of what it writes first, the run scopes it
    // from the objects of its plan and what still runs as it writes them —
    // what the mute keeps quiet held quiet — reading no record. Not scoped,
    // the run is refused before its question: the option promised a rewind.
    let checkpointFirst: AutopilotCheckpointFirst | undefined;
    if (payload.checkpointFirst !== undefined && writePlan.totalRows > 0) {
      read ??= await this.readTargetAutomation(operation.targetOrgId, plan);
      const scoped = await this.checkpointFirstOf(
        msg,
        operation.targetOrgId,
        plan,
        payload.checkpointFirst,
        { read, mute },
        abortController.signal,
      );
      if ('refused' in scoped) {
        recordWriteRun(this.deps, {
          action: 'autopilot_execute',
          module: 'autopilot',
          operationId: msg.id,
          orgId: operation.targetOrgId,
          outcome: 'stopped',
          guard: guardDecision,
          ...(auditFit ? { fit: auditFit } : {}),
          code: AUTOPILOT_GATE_CODES.CHECKPOINT_REFUSED,
        });
        const stop = new Error(scoped.refused);
        sendHandlerError(this.deps, 'autopilot:execute', 'autopilot:error', msg, stop, {
          code: AUTOPILOT_GATE_CODES.CHECKPOINT_REFUSED,
        });
        settle(stop);
        return;
      }
      checkpointFirst = scoped;
    }
    // What the target runs on the objects the plan writes, read once: its
    // emails are counted from it, and what may send one found in it.
    if (writePlan.totalRows > 0) {
      read ??= await this.readTargetAutomation(operation.targetOrgId, plan);
    }
    const emails = await this.targetEmails(
      operation.targetOrgId,
      plan,
      writePlan,
      mute ? mute.automation : read,
    );
    // The writes of the objects the plan writes records of: what may send an
    // email as they go in, or as their lookups are filled after their wave.
    const planObjects = new Set(writePlan.objects.map(({ objectApiName }) => objectApiName));
    const writes: RunEmailsInput['writes'] = (objectApiName, write) =>
      planObjects.has(objectApiName) && AUTOPILOT_WRITES(objectApiName, write);
    // Whether the target delivers the emails of what still runs once the
    // mute's plan holds: read last before the question, as the user the run
    // writes as, only when something may send one, and never with Apex in a
    // production org. The question's answer is the accord.
    const orgName = orgDisplayName(targetOrg, operation.targetOrgId);
    const sourceName = orgDisplayName(
      this.deps.orgManager.getOrg(operation.sourceOrgId),
      operation.sourceOrgId,
    );
    const runEmails: RunEmails | undefined = read
      ? await runEmailsOf({
          read,
          ...(mute?.plan ? { plan: mute.plan } : {}),
          writes,
          readDeliverability: async () =>
            guardRequest.orgTier === 'production'
              ? NO_APEX_IN_PRODUCTION
              : readEmailDeliverability(
                  await getJsforceConnection(
                    operation.targetOrgId,
                    this.deps.orgRegistry,
                    this.deps.orgManager,
                  ),
                ),
          accepted: false,
          target: orgName,
          run: 'autopilot',
          keepsAddresses: payload.keepContactPoints === true,
        })
      : undefined;
    const readBefore = this.sourceReadBefore(operation);
    // Of a run that reads its texts for who it copies, the requests that read
    // them before its first write.
    const namesAhead = (await this.oneLineTextsOf(operation))?.requests;
    // The same plan run again makes a second copy of each record: asked about
    // before the first write, with how many the last run left.
    const earlierRuns = await this.again.copiesOf(operation, {
      objects: writePlan.objects,
      scan: scanResult,
    });
    const gate = await gateAutopilotWrite({
      plan: writePlan,
      ...earlierRuns,
      classificationNotRead: classificationNotReadOf(plan, writePlan),
      storage: await this.readTargetDataStorage(operation.targetOrgId),
      readApiBudget: () => this.readApiBudgetOf(operation.targetOrgId),
      confirmAboveRecords: this.confirmAboveRecords(),
      emails: emails.checks,
      ...(emails.unread !== undefined ? { emailsUncounted: emails.unread } : {}),
      org: orgName,
      orgTier: guardRequest.orgTier,
      confirm: (question) => guard.confirmRun(question),
      ...(checkpointFirst ? { checkpointFirst } : {}),
      // The record types the target gave, read back once the writes are through.
      readBack: autopilotReadBackOf(writePlan),
      picklistReads: await this.picklistReadsOf(operation, writePlan),
      // The lease of its mute, from its take to its release: priced nowhere,
      // a run that muted the target sent six requests or more past its price.
      mute: muteLeaseRequests(mute?.plan),
      ...(runEmails ? { runEmails } : {}),
      // Its reads of the source, against what the source has left today:
      // only the target's requests were judged. And what the scan and the
      // fit read of it, which its question said nothing of.
      source: {
        org: sourceName,
        readApiBudget: () => this.readApiBudgetOf(operation.sourceOrgId),
        ...(readBefore ? { readBefore } : {}),
        ...(namesAhead !== undefined ? { namesAhead } : {}),
      },
    });
    if (!gate.go) {
      recordWriteRun(this.deps, {
        action: 'autopilot_execute',
        module: 'autopilot',
        operationId: msg.id,
        orgId: operation.targetOrgId,
        outcome: 'stopped',
        guard: guardDecision,
        ...(auditFit ? { fit: auditFit } : {}),
        code: gate.code,
        details: runEmailsDetailsOf(gate.emails),
      });
      const stop = new Error(gate.message);
      // Refused for its reads of the source, it says the source's figures,
      // and offers no fit to the target, which would leave them where they were.
      const source = 'source' in gate ? gate.source : undefined;
      sendHandlerError(this.deps, 'autopilot:execute', 'autopilot:error', msg, stop, {
        code: AUTOPILOT_GATE_CODES[gate.code],
        ...(source
          ? { extraPayload: { source: { org: sourceName, ...source } } }
          : await this.fitOffer(operation, gate, writePlan, checkpointFirst)),
      });
      settle(stop);
      return;
    }

    // Held and let go on from there as from the page, which may be closed since.
    this.liveTracker?.register(msg.id, 'autopilot', 'Autopilot run', totalRecords, {
      pausable: true,
    });
    // Let through: what it is about to write, for a gate of the same target
    // to take off until its entry ends it. Two runs into one org at once did
    // not see each other.
    noteRunBegun(
      { action: 'autopilot_execute', orgId: operation.targetOrgId, operationId: msg.id },
      { mb: gate.check.estimateMB, rowBytes: rowBytesOf(writePlan) },
    );
    const underWay = { requestId: msg.id, held: false };
    this.executingOperations.set(operation.id, underWay);
    /** Per object, what the run wrote, as each node settles. */
    const written = new Map<string, AuditObjectCounts>();
    // The compliance report counts what this run wrote, once it asks.
    operation.written = written;
    operation.mayHaveWritten = undefined;
    /** A run is recorded once, whichever way it ends. */
    let recorded = false;
    /** What the run muted of the target's automation, once it ended. */
    let mutedAutomation: MutedAutomation | undefined = mute?.muted;
    /** The checkpoint the gate took before the lease and the first write, when asked. */
    const taken: RunCheckpointTaken | undefined = gate.checkpoint;
    /** What became of it once the run ended: kept when the run wrote, deleted when it wrote none. */
    let checkpoint: RunCheckpointInfo | undefined;
    /** Whether the plan was handed to the executor: what it wrote is said only by its nodes. */
    let writing = false;
    /** What it creates, kept on this machine as each call answers. */
    const kept = this.again.keeperOf(msg.id, operation);
    if (taken) kept?.checkpoint(taken);
    let ending: Parameters<AutopilotSecondRun['end']>[1] = { status: 'failure' };
    const recordRun = (
      outcome: 'success' | 'partial' | 'failure' | 'stopped' | 'cancelled',
      contactPoints?: ForgeContactPointsReport,
    ): void => {
      if (recorded) return;
      recorded = true;
      recordWriteRun(this.deps, {
        action: 'autopilot_execute',
        module: 'autopilot',
        operationId: msg.id,
        orgId: operation.targetOrgId,
        outcome,
        guard: guardDecision,
        objects: [...written.values()],
        source: { origin: 'org', orgId: operation.sourceOrgId },
        // Stopped before it wrote anything, under the code a cancelled
        // Forge run is recorded with: read as a failure otherwise.
        ...(outcome === 'stopped' ? { code: RUN_CANCELLED } : {}),
        ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
        ...(checkpoint?.state === 'taken' ? { checkpointId: checkpoint.checkpointId } : {}),
        ...(auditFit ? { fit: auditFit } : {}),
        // Whether the target delivered the emails of what still ran, and what
        // became of the emails and phone numbers it wrote, counted.
        details: {
          ...runEmailsDetailsOf(gate.emails),
          ...contactPointsAudit(contactPoints).details,
        },
      });
    };
    try {
      if (payload.grappeThreshold) {
        this.deps.log(`[GRAPPE] autopilot threshold set to ${payload.grappeThreshold}`);
      }

      // Send node-progress 'processing' for all nodes in each wave before execution
      for (const wave of plan.waves) {
        for (const objectApiName of wave.objects) {
          this.sendNodeProgress(msg, String(objectApiName), 'processing', wave.order);
        }
      }

      /** What an object settled on, and whether the run was asked to stop by then, wherever from. */
      const settledOn = (
        name: string,
        status: AutopilotNodeRunStatus,
        wave: number,
        extra: Partial<AutopilotNodeProgress['payload']>,
      ): void =>
        this.sendNodeProgress(msg, name, status, wave, {
          ...extra,
          ...(abortController.signal.aborted ? { stopAsked: true } : {}),
        });

      /*
       * Forward each node as it settles, while the run is still going.
       *
       * The loop above marks every node of every wave as processing before
       * anything starts, and the loop below marks them all done once
       * everything has finished — so between the two the panel called "live
       * stats" sat in silence for the length of the run, showing 0 records
       * written of 243 and 0 API calls of 131. The executor was emitting the
       * real numbers the whole time and nothing subscribed.
       *
       * The reconciliation loop below is kept: it is the authority on which
       * nodes completed, failed or were skipped, and re-sending a terminal
       * status a node already reached changes nothing on the page.
       */
      const waveOf = new Map<string, number>();
      for (const wave of plan.waves) {
        for (const objectApiName of wave.objects) waveOf.set(String(objectApiName), wave.order);
      }

      // The lease is taken before the first write and given back as the run
      // ends, written, failed, stopped or thrown alike. Refused, what it had
      // assigned taken back, the run stops under its code, as a mute refused
      // at its plan does: it ended a failure under none.
      const held = mute?.prepared
        ? await mute.prepared.acquire(msg.id).catch((err: unknown) => {
            if (!isMuteRefusedError(err)) throw err;
            return err;
          })
        : undefined;
      if (isMuteRefusedError(held)) {
        if (taken) checkpoint = await this.settleCheckpoint(taken, false);
        recorded = true;
        recordWriteRun(this.deps, {
          action: 'autopilot_execute',
          module: 'autopilot',
          operationId: msg.id,
          orgId: operation.targetOrgId,
          outcome: 'stopped',
          guard: guardDecision,
          ...(auditFit ? { fit: auditFit } : {}),
          code: held.code,
        });
        this.liveTracker?.fail(msg.id, held.message);
        sendHandlerError(this.deps, 'autopilot:execute', 'autopilot:error', msg, held, {
          code: held.code,
          ...(checkpoint ? { extraPayload: { checkpoint } } : {}),
        });
        settle(held);
        return;
      }
      if (held) mutedAutomation = held.outcome;
      // Read back against its plan: a set it does not hold leaves running a
      // sender of emails no one was asked about, and the run writes nothing.
      const relit = held
        ? runEmails?.afterLease(held.outcome, gate.emails?.accepted === true)
        : undefined;
      if (held && relit) {
        mutedAutomation = await held.release();
        if (taken) checkpoint = await this.settleCheckpoint(taken, false);
        recorded = true;
        recordWriteRun(this.deps, {
          action: 'autopilot_execute',
          module: 'autopilot',
          operationId: msg.id,
          orgId: operation.targetOrgId,
          outcome: 'stopped',
          guard: guardDecision,
          code: relit.code,
          muted: auditMutedOf(mutedAutomation),
          details: runEmailsDetailsOf(gate.emails),
        });
        const message = emailsRefusalWords(
          relit.message,
          'autopilot',
          'Untick Mute automation to be asked about them and run it all the same',
        );
        const stop = new Error(message);
        this.liveTracker?.fail(msg.id, message);
        sendHandlerError(this.deps, 'autopilot:execute', 'autopilot:error', msg, stop, {
          code: AUTOPILOT_GATE_CODES.EMAILS_NOT_ACCEPTED,
          ...(checkpoint ? { extraPayload: { checkpoint } } : {}),
        });
        settle(stop);
        return;
      }
      writing = true;
      const source = operation.connections?.source;
      const ran = this.orchestrator.executePlan(
        plan,
        graph,
        rules,
        scanResult.recordCounts,
        (event) => {
          const name = String(event.objectApiName);
          // An object whose last records went in after the others is said
          // again, untimed: the time it said first stands.
          const took = event.elapsedMs ? { elapsedMs: event.elapsedMs } : {};
          written.set(name, {
            ...emptyCounts(name),
            ...(event.type === 'node-completed'
              ? { created: event.successCount, failed: event.failureCount }
              : {
                  created: event.partialSuccessCount,
                  failed: event.failureCount ?? 0,
                  ...(event.notSent ? { notSent: event.notSent } : {}),
                }),
          });
          // Live Operations shows the run's records as its nodes settle.
          const processed = [...written.values()].reduce((s, c) => s + c.created + c.failed, 0);
          this.liveTracker?.updateProgress(
            msg.id,
            totalRecords > 0 ? Math.round((processed / totalRecords) * 100) : 0,
            processed,
            totalRecords,
            name,
          );
          if (event.type === 'node-completed') {
            settledOn(name, 'completed', waveOf.get(name) ?? 0, {
              recordCount: event.successCount,
              failureCount: event.failureCount,
              linkedCount: event.linkedCount,
              refusals: event.refusals,
              apiCallsUsed: event.apiCallsUsed,
              ...took,
            });
          } else {
            settledOn(name, 'failed', waveOf.get(name) ?? 0, {
              // The records written before it failed are real work, and the
              // reconciliation loop below reports none of them.
              recordCount: event.partialSuccessCount,
              failureCount: event.failureCount,
              linkedCount: event.linkedCount,
              refusals: event.refusals,
              ...(event.notSent ? { notSent: event.notSent } : {}),
              // The first refusal; the rest are in `refusals`, counted by code.
              // Joined, a node of five hundred refused records sent five
              // hundred messages as one line.
              error: event.errors[0] ?? `Execution failed for ${name}`,
              ...took,
            });
          }
        },
        abortController.signal,
        // Of an object that was not selected, only the records the selection
        // references: read by id, as the scan found them.
        scanResult.parentIds,
        // Emails and phone numbers neutralized unless the review step's box
        // was unticked, and the lease, which the executor gives back once its
        // last write is through, before it reads back the record types the
        // target gave: see `AutopilotRunOptions`.
        {
          ...(operation.connections ? { connections: operation.connections } : {}),
          // What a pause and a resume name it by.
          runId: msg.id,
          ...(payload.keepContactPoints === true ? { keepContactPoints: true } : {}),
          // What tells the encrypted fields read masked and, under the framework
          // that reads them, the texts of one line.
          sourceDescribes: scanResult.objectDescribes,
          ...(notWritten.size > 0 ? { leftOutOfThePlan: leftOut } : {}),
          // And of whom the records point at, of an object the plan leaves out,
          // which no other framework looks for in a text.
          ...(plan.complianceFramework === 'every_personal_field' && source
            ? { describeSource: async (name: string) => (await source.describe(name)).fields }
            : {}),
          ...(held
            ? {
                lease: { assigned: held.outcome.assigned.length, giveBack: () => held.release() },
              }
            : {}),
          // A record read that came to name one the fit cut stays out with it.
          ...(fit ? { fit: fit.run } : {}),
          // The calls it may send again smaller, out of what the day leaves.
          ...(gate.splitAllowance !== undefined ? { splitAllowance: gate.splitAllowance } : {}),
          ...(kept ? { kept } : {}),
        },
      );
      // Paused while its mute was assigned, before there was an execution to
      // hold: said paused, it went on writing.
      if (underWay.held) this.orchestrator.pause(msg.id);
      const result = await ran.finally(async () => {
        if (held) mutedAutomation = await held.release();
      });
      // Kept once the run wrote a record, or may have, whatever it came to;
      // deleted when it wrote none — a stop before its first write, every
      // record refused.
      const wrote = result.totalSuccess > 0 || result.mayHaveWritten === true;
      if (taken) checkpoint = await this.settleCheckpoint(taken, wrote);
      operation.mayHaveWritten = Object.entries(result.objectOutcomes ?? {}).flatMap(
        ([name, outcome]) => (outcome.mayHaveWritten ? [name] : []),
      );

      // Each node settled on the status the executor gave it: completed,
      // failed, skipped or stopped.
      const completedSet = new Set(result.completedObjects);
      const failedSet = new Set(result.failedObjects);
      const skippedSet = new Set(result.skippedObjects);
      const stoppedSet = new Set(result.stoppedObjects ?? []);
      /**
       * What a stop kept the updates after the waves from giving back, per
       * object: records that keep a lookup empty, records left a draft.
       */
      const leftByStop: AutopilotStopLeftover[] = [];
      /** The emails a stop kept from the target while they waited for their task. */
      let emailsHeldForTheirTask = 0;
      /** What the second pass left empty in the records written, per object. */
      const lookupsNotFilled: AutopilotLookupsNotFilled[] = [];
      /** What the end of the run left a draft in the records written, per object. */
      const statusesNotApplied: AutopilotStatusesNotApplied[] = [];
      const statusesGivenShort: Array<StatusesGivenShort & { objectApiName: string }> = [];
      /** The objects cut short by what their read or a call of theirs threw. */
      const cutShort: AutopilotObjectCutShort[] = [];

      for (const wave of plan.waves) {
        for (const objectApiName of wave.objects) {
          const name = String(objectApiName);
          // What the node really came to — written, linked, refused and why —
          // rather than the records the scan counted: sent as the node's
          // terminal status, the scan's count overwrote a partial node's real
          // figures and its refusals with a clean "all written".
          const outcome = result.objectOutcomes?.[name];
          const statuses = result.statuses?.[name];
          const lookups = result.lookups?.[name];
          // Read and never sent: the platform writes them itself, or they
          // hang from one it does. Neither written nor failed, so said apart.
          const leftOut = (outcome?.leftToThePlatform ?? []).filter(
            ({ why }) => why.rows.noun !== A_USER.noun,
          );
          // But for a record that names a user, whom nothing writes.
          const namingUsers = (outcome?.leftToThePlatform ?? []).reduce(
            (sum, { count, why }) => (why.rows.noun === A_USER.noun ? sum + count : sum),
            0,
          );
          const countOf = (kind: (untied?: EmailRelationMissing) => boolean): number =>
            leftOut.reduce((sum, { count, why }) => sum + (kind(why.untied) ? count : 0), 0);
          // Nor a relation of an address its email does not hold, which nothing writes.
          const emailRelationsWithoutAddress = countOf((untied) => untied === 'address');
          const leftToThePlatform = countOf((untied) => untied !== 'address');
          const emailRelationsUntied = countOf((untied) => !!untied && untied !== 'address');
          const settled = {
            ...(outcome
              ? {
                  recordCount: outcome.written,
                  failureCount: outcome.failed,
                  linkedCount: outcome.linked,
                  refusals: outcome.refusals,
                  ...(outcome.mayHaveWritten ? { mayHaveWritten: true as const } : {}),
                  ...(leftToThePlatform > 0 ? { leftToThePlatform } : {}),
                  ...(emailRelationsUntied > 0 ? { emailRelationsUntied } : {}),
                  ...(emailRelationsWithoutAddress > 0 ? { emailRelationsWithoutAddress } : {}),
                  ...(namingUsers > 0 ? { namingUsers } : {}),
                  // Said in the node's detail, as Forge's results say them.
                  ...(outcome.currenciesReplaced
                    ? { currenciesReplaced: outcome.currenciesReplaced }
                    : {}),
                  ...(outcome.pricesSettled ? { pricesSettled: outcome.pricesSettled } : {}),
                  ...(outcome.listPricesLeftOut
                    ? { listPricesLeftOut: outcome.listPricesLeftOut }
                    : {}),
                  ...(outcome.pricesAtStandard
                    ? { pricesAtStandard: outcome.pricesAtStandard }
                    : {}),
                  // The picklist values the target does not take, and what went in instead.
                  ...(outcome.picklistValuesChanged
                    ? { picklistValuesChanged: outcome.picklistValuesChanged }
                    : {}),
                  // The type the target gave the records created without one.
                  ...(outcome.recordTypeGiven ? { recordTypeGiven: outcome.recordTypeGiven } : {}),
                  ...(outcome.cutSinceFit !== undefined
                    ? { cutSinceFit: outcome.cutSinceFit }
                    : {}),
                  // The records sent again for a lock and what they came to:
                  // the command line said them, and the panel only the
                  // refusals of those the lock still held.
                  ...(outcome.sentAgainForALock
                    ? { sentAgainForALock: outcome.sentAgainForALock }
                    : {}),
                  // The records written without an address the target takes for none.
                  ...(outcome.writtenWithoutFields
                    ? { writtenWithoutFields: outcome.writtenWithoutFields }
                    : {}),
                }
              : {}),
            ...(statuses
              ? { statusesApplied: statuses.applied, statusRefusals: statuses.refusals }
              : {}),
            ...(lookups ? { lookupsFilled: lookups.filled, lookupRefusals: lookups.refusals } : {}),
          };
          if (completedSet.has(name)) {
            settledOn(name, 'completed', wave.order, {
              recordCount: scanResult.recordCounts.get(name) ?? 0,
              failureCount: 0,
              ...settled,
            });
          } else if (failedSet.has(name)) {
            // Cut short by what its read or a call of it threw: the records it
            // kept from the target count, for the audit too, as a stop's do.
            const notSent = outcome?.notSent ? { notSent: outcome.notSent } : {};
            if (outcome?.threw !== undefined) {
              const { unanswered } = outcome;
              cutShort.push({
                objectApiName: name,
                reason: outcome.threw,
                ...notSent,
                ...(unanswered ? { unanswered } : {}),
              });
              written.set(name, {
                ...emptyCounts(name),
                created: outcome.written,
                failed: outcome.failed,
                ...notSent,
              });
            }
            settledOn(name, 'failed', wave.order, {
              ...settled,
              ...notSent,
              // The Salesforce message is the only actionable part; the generic
              // line is a fallback for a failure the executor could not
              // attribute to the node.
              error: result.nodeErrors?.[name] ?? `Execution failed for ${name}`,
            });
          } else if (skippedSet.has(name)) {
            // Skipped by the user's Skip Node before its turn: none of it was
            // sent. It was settled as completed with no record, and the
            // graph and the compliance report's timeline said Completed of an
            // object nothing was written to; the audit did not list it, and
            // the entry read as a run that never met it.
            const notSent = (scanResult.recordCounts.get(name) ?? 0) - (notWritten.get(name) ?? 0);
            written.set(name, {
              ...emptyCounts(name),
              skipped: 'counted',
              ...(notSent > 0 ? { notSent } : {}),
            });
            settledOn(name, 'skipped', wave.order, {
              recordCount: 0,
              failureCount: 0,
              ...(notSent > 0 ? { notSent } : {}),
            });
          } else if (stoppedSet.has(name)) {
            // Cut short or never reached by the stop: what it wrote, and what
            // it never sent, which the audit counts apart — the emails that
            // waited for their task among them.
            const notSent = outcome?.notSent ?? 0;
            emailsHeldForTheirTask += outcome?.heldForTheirTask ?? 0;
            written.set(name, {
              ...emptyCounts(name),
              created: outcome?.written ?? 0,
              failed: outcome?.failed ?? 0,
              ...(notSent > 0 ? { notSent } : {}),
            });
            settledOn(name, 'stopped', wave.order, {
              ...settled,
              recordCount: outcome?.written ?? 0,
              failureCount: outcome?.failed ?? 0,
              ...(notSent > 0 ? { notSent } : {}),
            });
          }
          /** What the audit holds of the object: what it wrote, whatever settled it. */
          const counted = (): AuditObjectCounts =>
            written.get(name) ?? {
              ...emptyCounts(name),
              created: outcome?.written ?? 0,
              failed: outcome?.failed ?? 0,
            };
          // Of the failed, those of a call no answer came for: the org may hold them.
          if (outcome?.unanswered) {
            written.set(name, { ...counted(), mayHaveBeenWritten: outcome.unanswered });
          }
          // Written without an address the target takes for none.
          if (outcome?.writtenWithoutFields) {
            const { rows } = outcome.writtenWithoutFields;
            written.set(name, { ...counted(), writtenWithoutFields: rows });
          }
          // Written, and left unfinished by the stop: the audit counts them,
          // and the page says them with what the run did not write, so the
          // user knows what is left to fix. Neither was counted anywhere.
          const lookupsLeftEmpty = outcome?.lookupsLeftEmpty ?? 0;
          const statusesNotGivenBack = outcome?.statusesNotGivenBack ?? 0;
          if (lookupsLeftEmpty + statusesNotGivenBack > 0) {
            const left = {
              ...(lookupsLeftEmpty > 0 ? { lookupsLeftEmpty } : {}),
              ...(statusesNotGivenBack > 0 ? { statusesNotGivenBack } : {}),
            };
            const lookups = outcome?.lookupsLeftByField;
            leftByStop.push({ objectApiName: name, ...left, ...(lookups ? { lookups } : {}) });
            written.set(name, { ...counted(), ...left });
          }
          // Written, and left without a lookup the run tried to fill: counted
          // written and in no failure, those records read as whole on the
          // page and in the audit, the command line alone naming them.
          if (lookups?.leftEmpty !== undefined) {
            lookupsNotFilled.push({
              objectApiName: name,
              records: lookups.leftEmpty,
              refusals: lookups.refusals,
            });
            written.set(name, { ...counted(), lookupsNotFilled: lookups.leftEmpty });
          }
          // Written, and left a draft: as above, the page and the audit named
          // neither, an order standing at Draft in a run called a success.
          // Each record once, whatever reasons the target gave — summed by
          // reason, one order read as two — and in a column of its own: in
          // the stop's, a run that never stopped read "the run stopped".
          const leftDraft = statuses?.leftDraft ?? 0;
          if (statuses && leftDraft > 0) {
            statusesNotApplied.push({
              objectApiName: name,
              records: leftDraft,
              refusals: statuses.refusals,
            });
            written.set(name, { ...counted(), statusesNotApplied: leftDraft });
          }
          // Activated short of a product the target refused: the refused one
          // alone was named, and the order read as whole.
          if (statuses?.givenShort) {
            statusesGivenShort.push({ objectApiName: name, ...statuses.givenShort });
          }
        }
      }

      // Stopped by the user, the run is cancelled once it wrote a record or
      // had one refused, its counts saying which: it was recorded as partial,
      // as a run the org cut short is.
      const status = autopilotRunStatus(result);
      ending = { status, ...(result.stopped ? { cancelled: true } : {}) };
      recordRun(
        result.stopped
          ? result.totalSuccess + result.totalFailure > 0
            ? 'cancelled'
            : 'stopped'
          : status,
        result.contactPoints,
      );
      // Neutralized, field by field, or kept as the page asked, but for those
      // the framework replaced: the audit had them, and the results said
      // nothing of either.
      const contactPoints =
        payload.keepContactPoints === true
          ? contactPointsOfRun(result, rules)
          : result.contactPoints;
      // The rules its plan named, on what it wrote: nothing is asked again.
      const { duplicateRulesOnWritten } =
        await import('../../modules/autopilot/autopilotDuplicateRules.js');
      const duplicateRules = duplicateRulesOnWritten(
        await operation.duplicateRules,
        result.objectOutcomes,
      );

      // Its file told of the end first: the line that deletes from it is said.
      const line = await this.again.end(kept, ending, operation.targetOrgId);
      const takeBack = wrote ? line : undefined;

      const cutOff = new Set([...stoppedSet, ...cutShort.map((object) => object.objectApiName)]);
      const response = buildResponse(this.deps, msg, 'autopilot:completed', {
        status,
        ...(cutShort.length > 0 ? { cutShort } : {}),
        // What a run that died was cut by: what it wrote is in the target.
        ...(result.fatalError !== undefined ? { diedWith: result.fatalError } : {}),
        ...(takeBack !== undefined ? { takeBack } : wrote ? { deleteInOrg: true } : {}),
        totalRecords: recordsOfRun(result),
        totalSuccessCount: result.totalSuccess,
        totalFailureCount: result.totalFailure,
        totalElapsedMs: result.elapsedMs,
        totalApiCalls: result.apiCallsUsed ?? 0,
        ...(mutedAutomation ? { mutedAutomation } : {}),
        ...(checkpoint ? { checkpoint } : {}),
        ...(result.cutSinceFit !== undefined ? { cutSinceFit: result.cutSinceFit } : {}),
        ...(result.shortTexts ? { shortTexts: result.shortTexts } : {}),
        ...(result.heldInKeys ? { heldInKeys: result.heldInKeys } : {}),
        ...(result.textsCut ? { textsCut: result.textsCut } : {}),
        ...(result.encryptedFieldsLeftOut
          ? { encryptedFieldsLeftOut: result.encryptedFieldsLeftOut }
          : {}),
        ...(result.namesInTexts ? { namesInTexts: result.namesInTexts } : {}),
        ...(result.smallerCalls ? { smallerCalls: result.smallerCalls } : {}),
        ...(duplicateRules ? { duplicateRules } : {}),
        ...(contactPoints ? { contactPoints } : {}),
        ...(result.valuesSetSince ? { valuesSetSince: result.valuesSetSince } : {}),
        ...(lookupsNotFilled.length > 0 ? { lookupsNotFilled } : {}),
        ...(statusesNotApplied.length > 0 ? { statusesNotApplied } : {}),
        ...directRelationsOfRun(result),
        ...linkedWithoutOfRun(result),
        ...(statusesGivenShort.length > 0 ? { statusesGivenShort } : {}),
        ...(result.stopped || result.fatalError !== undefined
          ? {
              ...(result.stopped ? { stopped: true } : {}),
              notWritten: [...waveOf.keys()].filter((name) => cutOff.has(name)),
              ...(leftByStop.length > 0 ? { leftByStop } : {}),
              ...(emailsHeldForTheirTask > 0 ? { emailsHeldForTheirTask } : {}),
            }
          : {}),
      });
      this.deps.broker.postToWebview(response);
      /** The records it went through, those the target already held linked to among them. */
      const handled = result.totalSuccess + result.totalFailure + (result.totalLinked ?? 0);
      const wentThrough = { records: handled, of: totalRecords };
      if (result.stopped) this.liveTracker?.cancel(msg.id, wentThrough);
      else if (status === 'failure') {
        const why = result.fatalError ?? 'No record could be written.';
        this.liveTracker?.fail(msg.id, why, wentThrough);
      } else if (status === 'partial') this.liveTracker?.partial(msg.id, undefined, wentThrough);
      else this.liveTracker?.complete(msg.id, wentThrough);
      settle();
    } catch (err: unknown) {
      this.liveTracker?.fail(msg.id, extractErrorMessage(err));
      settle(err);
      // The checkpoint taken first is deleted when the run died before the
      // executor had the plan — its lease refused — and kept once it had it:
      // what it wrote before it died is what a rewind takes back.
      if (taken && checkpoint === undefined) {
        checkpoint = await this.settleCheckpoint(taken, writing);
      }
      // The nodes that settled before the run died say what it wrote.
      recordRun('failure');
      sendHandlerError(
        this.deps,
        'autopilot:execute',
        'autopilot:error',
        msg,
        err,
        checkpoint ? { extraPayload: { checkpoint } } : undefined,
      );
      sendAutopilotNotice(this.deps, 'AUTOPILOT_RUN_FAILED', { error: err });
    } finally {
      this.executingOperations.delete(operation.id);
      await this.again.end(kept, ending);
    }
  }

  /**
   * `sandforge.forge.maxRecordsPerObject`, Forge's: the records of a selected
   * object a run copies at most, the first by Id, no more than
   * {@link FORGE_MAX_RECORDS_PER_OBJECT_BOUND}. The plan was cut at 50 000
   * whatever the setting said.
   */
  private maxRecordsPerObject(): number {
    const value = this.deps.services?.getSandforgeSetting?.<unknown>(
      'forge.maxRecordsPerObject',
      FORGE_QUERY_MAX_RECORDS,
    );
    return typeof value === 'number' && Number.isFinite(value) && value >= 1
      ? Math.min(Math.floor(value), FORGE_MAX_RECORDS_PER_OBJECT_BOUND)
      : FORGE_QUERY_MAX_RECORDS;
  }

  /** `sandforge.safety.confirmAboveRecords`: the volume past which a run asks before it writes; 0 never asks. */
  private confirmAboveRecords(): number {
    const value = this.deps.services?.getSandforgeSetting?.<unknown>(
      'safety.confirmAboveRecords',
      DEFAULT_CONFIRM_ABOVE_RECORDS,
    );
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : DEFAULT_CONFIRM_ABOVE_RECORDS;
  }

  /** The data storage the target has, or why it could not be read. */
  private async readTargetDataStorage(
    targetOrgId: string,
  ): Promise<DataStorage | { unread: string }> {
    try {
      const conn = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      return await new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('autopilot:limits', () =>
        readDataStorage(limitsOfOrg(conn, targetOrgId)),
      );
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
  }

  /** Where and how a run that mutes keeps its lease, in place of the home directory's. */
  setMuteLeases(options: MuteLeaseOptions): void {
    this.muteLeases = options;
  }

  /** Where and how the mute leases are kept, when not the home directory's. */
  private muteLeases: MuteLeaseOptions = {};

  /**
   * The mute of a run that asked for one, planned from what the target runs
   * on the objects the plan writes. Throws `MuteRefusedError` when refused.
   */
  private async runMute(
    targetOrgId: string,
    plan: Pick<ExecutionPlan, 'waves'>,
  ): Promise<{ mute: RunMute; read: ForgeTargetAutomation | { unread: string } }> {
    const read = await this.readTargetAutomation(targetOrgId, plan);
    return { mute: await this.planMute(targetOrgId, read), read };
  }

  /** The mute planned from what was read of the target, nothing assigned. */
  private planMute(
    targetOrgId: string,
    read: ForgeTargetAutomation | { unread: string },
  ): Promise<RunMute> {
    return muteForRun(
      async () =>
        muteOrgOf(
          await getJsforceConnection(targetOrgId, this.deps.orgRegistry, this.deps.orgManager),
        ),
      read,
      { ...this.muteLeases, writes: AUTOPILOT_WRITES },
    );
  }

  /** What the target runs on the objects the plan writes, or why it could not be read. */
  private async readTargetAutomation(
    targetOrgId: string,
    plan: Pick<ExecutionPlan, 'waves'>,
  ): Promise<ForgeTargetAutomation | { unread: string }> {
    const reader = this.targetAutomation;
    return new TimeoutManager(AUTOMATION_TIMEOUT_MS)
      .withTimeout('autopilot:automation', () =>
        reader.read(targetOrgId, objectsThePlanWrites(plan)),
      )
      .catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
  }

  /**
   * The checkpoint a run asked to take of what it writes first, as its gate
   * holds it: its scope, read at the gate from the objects of the plan and
   * what still runs as it inserts and updates them once the mute's plan holds
   * (`stillRunningOf`), reading no record; and its take, which the gate makes
   * once the question is answered, stopped by the run's Stop. The run's own
   * mark alone does not refuse either. Why the run is refused, when it could
   * not be scoped.
   */
  private async checkpointFirstOf(
    msg: InboundRequest,
    targetOrgId: string,
    plan: Pick<ExecutionPlan, 'waves'>,
    request: RunCheckpointRequest,
    automation: { read: ForgeTargetAutomation | { unread: string }; mute?: RunMute },
    signal: AbortSignal,
  ): Promise<AutopilotCheckpointFirst | { refused: string }> {
    const checkpoints = this.beforeRunCheckpoints;
    if (!checkpoints) {
      return {
        refused: beforeRunFailedWords(
          new Error("SandForge's checkpoints are not set up in this window"),
        ),
      };
    }
    const { read, mute } = automation;
    // What could not be read creates nothing the scope can name: the
    // checkpoint holds the objects the plan writes, and the question says
    // what no read tells.
    const running =
      'objects' in read ? stillRunningOf(read, mute?.plan, AUTOPILOT_WRITES) : { firing: [] };
    const ask: BeforeRunAsk = {
      module: 'autopilot',
      orgId: targetOrgId,
      operationId: msg.id,
      written: objectsThePlanWrites(plan),
      running,
      request,
    };
    const own = { operationId: ownMarkOf(msg.id) };
    try {
      const estimate = await checkpoints.scope(ask, own);
      return { estimate, take: (planned) => checkpoints.take(ask, own, { planned, signal }) };
    } catch (err: unknown) {
      return { refused: beforeRunFailedWords(err) };
    }
  }

  /**
   * What becomes of the checkpoint a run took before its first write once the
   * run has ended: kept when it wrote a record, deleted when it wrote none.
   * One the checkpoints cannot settle is kept as it was taken, said in the log.
   */
  private async settleCheckpoint(
    taken: RunCheckpointTaken,
    wrote: boolean,
  ): Promise<RunCheckpointInfo> {
    const checkpoints = this.beforeRunCheckpoints;
    if (!checkpoints) return taken;
    try {
      return await checkpoints.settle(taken, wrote);
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] autopilot:execute: the checkpoint '${taken.name}' taken before the run is kept, ` +
          `as it could not be settled (${extractErrorMessage(err)})`,
      );
      return taken;
    }
  }

  /**
   * What a run refused for what its target has left carries to the page: the
   * figures of its refusal, and the plan against what the target says now,
   * which opens the way to fit it. Any other stop carries nothing.
   */
  private async fitOffer(
    operation: AutopilotOperation,
    gate: { code: string; check: StorageCheck },
    writePlan: WritePlan,
    checkpointFirst?: AutopilotCheckpointFirst,
  ): Promise<{ extraPayload: Record<string, unknown> } | Record<string, never>> {
    if (gate.code !== 'STORAGE_EXCEEDED' && gate.code !== 'API_BUDGET_EXCEEDED') return {};
    const { targetOrgId } = operation;
    const { check } = gate;
    const org = this.deps.orgManager.getOrg(targetOrgId);
    const figures = {
      org: orgDisplayName(org, targetOrgId),
      estimateMB: check.estimateMB,
      ...(check.verdict === 'unread'
        ? {}
        : { remainingMB: check.remainingMB, maxMB: check.maxMB, ...storageCountedOf(check) }),
    };
    // The refusal is said whatever its figures come to: without this, a read
    // that threw would leave the page waiting on a run that wrote nothing.
    try {
      const writeGate = await this.planWriteGate(
        operation,
        writePlan,
        await this.readTargetDataStorage(targetOrgId),
        checkpointFirst?.estimate,
      );
      return { extraPayload: { ...figures, writeGate } };
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] autopilot:execute: what the plan comes to could not be read again ` +
          `(${extractErrorMessage(err)})`,
      );
      return { extraPayload: figures };
    }
  }

  /**
   * The daily API requests an org has: the target's, read when its storage
   * could not be, and the source's, which the run's reads draw on.
   */
  private async readApiBudgetOf(orgId: string): Promise<ApiBudget> {
    const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
    return new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('autopilot:limits', () =>
      readApiBudget(conn),
    );
  }

  /**
   * The emails the target's flows send as the plan's records go in, per daily
   * limit, against what the target has left: its automation on the objects
   * the plan writes, read as Forge reads it, and its limits when something
   * sends. What could not be read is logged, and the gate asks about it.
   */
  private async targetEmails(
    targetOrgId: string,
    plan: Pick<ExecutionPlan, 'waves'>,
    writePlan: WritePlan,
    read?: ForgeTargetAutomation | { unread: string },
  ): Promise<AutopilotEmails> {
    const reader = this.targetAutomation;
    const emails = await autopilotEmails({
      plan: writePlan,
      objects: objectsThePlanWrites(plan),
      // A run that mutes counts the emails of what still runs; one that read
      // what the target runs for its checkpoint reads it no second time.
      readAutomation: (objects) =>
        read
          ? 'objects' in read
            ? Promise.resolve(read)
            : Promise.reject(new Error(read.unread))
          : new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout('autopilot:automation', () =>
              reader.read(targetOrgId, objects),
            ),
      readLimits: async () => {
        const conn = await getJsforceConnection(
          targetOrgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        return new TimeoutManager(LIMITS_TIMEOUT_MS).withTimeout('autopilot:limits', () =>
          readEmailLimits(conn),
        );
      },
    });
    if (emails.unread !== undefined) {
      this.deps.log(
        `[WARN] autopilot:execute: the emails the target's flows send were not counted: ` +
          `${emails.unread} could not be read`,
      );
    }
    for (const check of emails.checks.filter((c) => c.verdict === 'unread')) {
      this.deps.log(
        `[WARN] autopilot:execute: about ${check.emails} ${check.limit} from the target's ` +
          `flows, against a limit that could not be read: ${check.unread ?? ''}`,
      );
    }
    return emails;
  }

  /**
   * Send an autopilot:node-progress message to the webview.
   *
   * @param requestMsg - The original request message for correlationId.
   * @param objectName - The Salesforce object API name.
   * @param status - Node processing status.
   * @param wave - Wave number (0-based).
   * @param extra - Optional extra fields (recordCount, failureCount, error).
   */
  private sendNodeProgress(
    requestMsg: InboundRequest,
    objectName: string,
    status: AutopilotNodeRunStatus,
    wave: number,
    extra?: Omit<AutopilotNodeProgress['payload'], 'nodeId' | 'objectName' | 'status' | 'wave'>,
  ): void {
    const progressMsg = buildResponse(this.deps, requestMsg, 'autopilot:node-progress', {
      nodeId: objectName,
      objectName,
      status,
      wave,
      ...(extra ?? {}),
    } satisfies AutopilotNodeProgress['payload']);
    this.deps.broker.postToWebview(progressMsg);
  }

  /** Whether at least one operation is currently executing. */
  private hasExecutingOperation(): boolean {
    return this.executingOperations.size > 0;
  }

  /**
   * Hold a run before its next write, or let it go on: the one named, or the
   * last one started. Paused from its page, a run was let go on from there
   * alone: that page closed, Live Operations listed it paused with no way but
   * to stop it. With two runs under way, into two orgs, the one held and the
   * ones listed paused were not the same.
   */
  private handleRunPause(msg: InboundRequest, action: RunPauseAction): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const { orchestrator } = this;
    if (!orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const asked = validatePayload(runPausePayloadSchema, msg, 'autopilot:error', this.deps);
    if (asked === null) return;
    const pausing = action === 'pause';
    const channel = pausing ? 'autopilot:pause:response' : 'autopilot:resume:response';
    const underWay = [...this.executingOperations.values()];
    const named = asked?.operationId ?? asked?.requestId;
    const run =
      named === undefined ? underWay.at(-1) : underWay.find((one) => one.requestId === named);
    if (run === undefined) {
      sendAutopilotNotice(this.deps, 'AUTOPILOT_NOT_RUNNING');
      answerRunPause(this.deps, msg, channel, asked, undefined);
      return;
    }
    const { requestId } = run;
    try {
      orchestrator[action](requestId);
      run.held = pausing;
      // Listed paused in Live Operations, as a paused Sync run is.
      this.liveTracker?.[action](requestId);
      sendAutopilotNotice(this.deps, pausing ? 'AUTOPILOT_PAUSED' : 'AUTOPILOT_RESUMED');
      answerRunPause(this.deps, msg, channel, asked, {
        operationId: requestId,
        requestId,
        paused: pausing,
      });
    } catch (err: unknown) {
      sendHandlerError(this.deps, `autopilot:${action}`, 'autopilot:error', msg, err);
      sendAutopilotNotice(
        this.deps,
        pausing ? 'AUTOPILOT_PAUSE_FAILED' : 'AUTOPILOT_RESUME_FAILED',
        { error: err },
      );
    }
  }

  private handleSkipNode(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const parsed = validatePayload(
      autopilotSkipNodePayloadSchema,
      msg,
      'autopilot:error',
      this.deps,
    );
    if (!parsed) return;
    const payload = parsed;
    if (!this.hasExecutingOperation()) {
      sendAutopilotNotice(this.deps, 'AUTOPILOT_NOT_RUNNING');
      return;
    }
    try {
      this.orchestrator.skip(payload.objectApiName);
      sendAutopilotNotice(this.deps, 'AUTOPILOT_OBJECT_SKIPPED', { object: payload.objectApiName });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'autopilot:skip-node', 'autopilot:error', msg, err);
      sendAutopilotNotice(this.deps, 'AUTOPILOT_SKIP_FAILED', { error: err });
    }
  }

  private handleComplianceReport(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.orchestrator) {
      this.refuseNotReady(msg);
      return;
    }
    const operation = this.resolveCurrentOperation();
    if (!operation?.profile || !operation.rules || !operation.scanResult) {
      sendAutopilotNotice(this.deps, 'AUTOPILOT_NO_REPORT_DATA');
      return;
    }
    try {
      // What the run wrote of each object, not what its plan set out to copy:
      // the plan's counts said every record anonymized, those the target
      // refused and those a stop never sent among them. A report asked
      // before any run counts none.
      const written = new Map(
        [...(operation.written ?? new Map<string, AuditObjectCounts>())].map(([name, counts]) => [
          name,
          counts.created,
        ]),
      );
      // The fields the scan read for personal data, every object of the plan:
      // it was given the number of objects, under the name of the fields.
      const scanned = operation.fit?.scan ?? operation.scanResult;
      const fieldsScanned = [...scanned.objectDescribes.values()].reduce(
        (sum, described) => sum + described.fields.length,
        0,
      );
      // The orgs by their own ids, as the audit trail names them: it said none.
      const organizationIdOf = (orgId: string): string =>
        organizationIdNowOf(this.deps, orgId) ?? orgId;
      const report = this.orchestrator.generateReport(
        operation.profile,
        operation.rules,
        written,
        organizationIdOf(operation.sourceOrgId),
        organizationIdOf(operation.targetOrgId),
        fieldsScanned,
        operation.mayHaveWritten,
      );
      const response = buildResponse(this.deps, msg, 'autopilot:compliance-report', { report });
      this.deps.broker.postToWebview(response);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'autopilot:compliance-report', 'autopilot:error', msg, err);
      sendAutopilotNotice(this.deps, 'AUTOPILOT_REPORT_FAILED', { error: err });
    }
  }
}
