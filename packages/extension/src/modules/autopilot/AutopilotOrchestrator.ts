/**
 * AutopilotOrchestrator — Central coordinator for the Autopilot module.
 * Orchestrates the full flow: scan -> graph -> compliance -> plan -> execute -> report.
 * Uses dependency injection for all sub-services.
 */

import type {
  AutopilotConfig,
  AutopilotGraph,
  ExecutionPlan,
  ComplianceFrameworkType,
  AutopilotAnonymizationRule,
  AutopilotEvent,
  PIIFieldDetection,
  ComplianceProfile,
  ComplianceReport,
  AutopilotPlanScope,
  GrappeConfig,
  AutopilotNodeCompletedEvent,
  AutopilotNodeFailedEvent,
  AutopilotObjectListing,
  ApiName,
  AutopilotFitMode,
  AutopilotFitReport,
  ForgeTargetAutomation,
  MutePlan,
} from '@sandforge/shared';
import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import { writeOrderOf } from '../../core/common/insertionOrder.js';
import { notSentByACopy } from '../../core/common/platformRecords.js';
import type { FitBudget } from '../forge/fitBudget.js';
import type {
  SchemaScanner,
  AutopilotConnection,
  SchemaScanResult,
  ScanOptions,
  FitRow,
} from './SchemaScanner.js';
import { relationLeftOut } from './planEmailRelations.js';
import { rowsIn, rowsNotWritten } from './planPlatformRows.js';
import {
  chooseFitRecords,
  fitLookupsOf,
  fitRoomOf,
  fitWritesOf,
  fittedScanOf,
  runFitOf,
  type AutopilotFitHeldBy,
  type AutopilotRunFit,
} from './autopilotFit.js';
import { personalDataNotCovered, withAiDetections, withWhatWasReadOf } from './personalFields.js';
import type {
  DependencyGraphBuilder,
  GraphObjectDescribe,
  GraphFieldDescribe,
} from './DependencyGraphBuilder.js';
import { lookupsOfCycles, planInWriteOrder, type DescribeLookups } from './planOrder.js';
import type { ComplianceEngine } from './ComplianceEngine.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import type { ExecutionPlanGenerator } from './ExecutionPlanGenerator.js';
import type { RecordIdRemapper } from './RecordIdRemapper.js';
import type {
  AutopilotExecutor,
  AutopilotRunOptions,
  ExecutionResult,
} from './AutopilotExecutor.js';
import type { AutopilotGrappeAdapter } from './AutopilotGrappeAdapter.js';

/** Local alias matching the autopilot domain name. */
type AnonymizationRule = AutopilotAnonymizationRule;

/** Grappe event emitted during partitioned autopilot execution */
export interface AutopilotGrappeEvent {
  type: 'grappe:started' | 'grappe:partitionProgress' | 'grappe:completed';
  payload: Record<string, unknown>;
}

/** The two orgs a run reads and writes: those its plan was scanned from. */
export interface AutopilotRunConnections {
  source: AutopilotConnection;
  target: AutopilotConnection;
}

/** Dependencies for the orchestrator, injected at construction time. */
export interface AutopilotOrchestratorDeps {
  /** Schema scanner for source/target org discovery. */
  schemaScanner: SchemaScanner;
  /** Builder for the dependency graph. */
  graphBuilder: DependencyGraphBuilder;
  /** Compliance engine for PII rules and reporting. */
  complianceEngine: ComplianceEngine;
  /** Smart anonymizer for PII fields. */
  anonymizer: SmartAnonymizer;
  /** Execution plan generator. */
  planGenerator: ExecutionPlanGenerator;
  /** Record ID remapper for lookup fields. */
  remapper: RecordIdRemapper;
  /**
   * Factory creating a fresh plan executor per execution. Pause/skip state
   * lives on the executor instance, so one instance per execution is what
   * isolates concurrent (and successive) runs from each other — a shared
   * singleton would leak `paused`/`skippedObjects` across executions.
   * Construction is trivial (deps + batch size), so per-execution instances
   * cost nothing. It is given the run's own connections, when the caller said
   * them: kept beside the factory instead, those of a later scan took over a
   * run reviewed and confirmed for another org.
   */
  createExecutor: (connections?: AutopilotRunConnections) => AutopilotExecutor;
  /** Grappe adapter; its presence is part of what activates the start/end bracketing. */
  grappeAdapter: AutopilotGrappeAdapter;
  /** Grappe mode configuration. */
  grappeConfig?: GrappeConfig;
  /** Callback for grappe events. */
  onGrappeEvent?: (event: AutopilotGrappeEvent) => void;
}

/** Full result of an autopilot run. */
export interface AutopilotResult {
  /** The dependency graph. */
  graph: AutopilotGraph;
  /** The execution plan. */
  plan: ExecutionPlan;
  /** The compliance profile applied. */
  complianceProfile: ComplianceProfile;
  /** Execution result summary. */
  executionResult: ExecutionResult;
  /** Compliance report after execution. */
  complianceReport: ComplianceReport;
}

/** What fitting a plan to its target's storage is given: see `AutopilotOrchestrator.fitPlan`. */
export interface AutopilotFitAsk {
  /** The plan as it stands: its scan, graph, plan and rules. */
  scan: SchemaScanResult;
  graph: AutopilotGraph;
  plan: ExecutionPlan;
  rules: AnonymizationRule[];
  /** What a person asked of the fit. */
  mode: AutopilotFitMode;
  /** What the target allows it (`fitBudgetOf`), read from its `/limits`. */
  budget: FitBudget;
  /** What the target runs on the objects of the plan, the read the run makes once. */
  automation: ForgeTargetAutomation | { unread: string };
  /** The sets the run's mute is to hold, nothing assigned; absent for a run that does not mute. */
  mutePlan?: Pick<MutePlan, 'assign'>;
  /** Each object's lookups in the target, which the run orders its cycles by. */
  describeLookups?: DescribeLookups;
  /** The most records the run may write in all, beside what the org allows. */
  maxRecords?: number;
  /**
   * The lists of addresses the emails of the plan go in without, whose
   * relations the run does not write: they take nothing of what bounds the fit.
   */
  addressListsLeftOut?: readonly string[];
  /** Batch size for API call estimation of the plan fitted. */
  batchSize?: number;
  /** Told what the fit reads, for whoever waits on it. */
  onProgress?: (line: string) => void;
}

/**
 * What fitting a plan came to. `fitted` is the plan to review and to run, its
 * report in `plan.scope.fitted`; absent when the plan fits as it stands, and
 * when `cannotFit` says why nothing is proposed.
 */
export interface AutopilotPlanFit {
  /** What held the plan: `whole` when nothing was cut. */
  heldBy: AutopilotFitHeldBy;
  report: AutopilotFitReport;
  cannotFit?: string;
  /** Why no room was kept for the target's automation: it could not be read. */
  automationUnread?: string;
  /** Of each selected object, the ids kept: what the summary names. */
  keptIds: ReadonlyMap<ApiName, readonly string[]>;
  fitted?: {
    scan: SchemaScanResult;
    graph: AutopilotGraph;
    plan: ExecutionPlan;
    /** Passed to the run (`AutopilotRunOptions.fit`). */
    run: AutopilotRunFit;
  };
}

/** Listener for orchestrator events. */
export type OrchestratorEventListener = (event: AutopilotEvent) => void;

/**
 * Central orchestrator for the Autopilot module.
 * Coordinates the full flow: scan -> graph -> compliance -> plan -> execute -> report.
 */
export class AutopilotOrchestrator {
  private readonly deps: AutopilotOrchestratorDeps;
  private eventListeners: OrchestratorEventListener[] = [];
  /**
   * Executors currently inside `execute()`, most recently started last.
   * pause/resume/skip target the latest one — the fixed message protocol
   * carries no operation id, so "latest wins" matches the handler semantics.
   */
  private readonly runningExecutors: Array<{ executor: AutopilotExecutor; runId?: string }> = [];
  /**
   * Skips registered while no execution is running. They are applied to the
   * next execution (historical "skip before execute" semantics) and consumed,
   * so they never leak into executions beyond that one.
   */
  private readonly pendingSkips = new Set<string>();

  /** @param deps - Injected dependencies for all sub-services. */
  constructor(deps: AutopilotOrchestratorDeps) {
    this.deps = deps;
  }

  /**
   * Register an event listener.
   * @param listener - Callback invoked for each event.
   * @returns Unsubscribe function.
   */
  onEvent(listener: OrchestratorEventListener): () => void {
    this.eventListeners.push(listener);
    return () => {
      this.eventListeners = this.eventListeners.filter((l) => l !== listener);
    };
  }

  /**
   * Emit an event to all registered listeners.
   * Listener errors are silently caught to avoid breaking the orchestration flow.
   */
  private emitEvent(event: AutopilotEvent): void {
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch {
        /* isolated — listener errors must not break orchestration */
      }
    }
  }

  /**
   * Before step 1: the objects a run may copy, for the user to choose from,
   * without a describe or a count of any (`SchemaScanner.listObjects`).
   */
  listObjects(
    sourceConn: AutopilotConnection,
    targetConn: AutopilotConnection,
    includeStandardObjects: boolean,
  ): Promise<AutopilotObjectListing[]> {
    return this.deps.schemaScanner.listObjects(sourceConn, targetConn, includeStandardObjects);
  }

  /** The records of the objects the user picked, counted in the source: one `COUNT()` each. */
  countObjects(
    sourceConn: AutopilotConnection,
    objectNames: ApiName[],
  ): Promise<Map<ApiName, number>> {
    return this.deps.schemaScanner.countObjects(sourceConn, objectNames);
  }

  /**
   * Step 1: Scan schemas on source and target orgs.
   * @param sourceConn - Connection to the source org.
   * @param targetConn - Connection to the target org.
   * @param config - Object selection (at least one object), standard-object
   *   flag, and how far the walk to the parents goes.
   * @param onProgress - Told what the scan is doing, for whoever waits on it.
   * @returns Schema scan result with describes, dependencies, and record counts.
   */
  async scanSchemas(
    sourceConn: AutopilotConnection,
    targetConn: AutopilotConnection,
    config: Pick<
      AutopilotConfig,
      'selectedObjects' | 'includeStandardObjects' | 'maxDepth' | 'maxObjects'
    > &
      Pick<ScanOptions, 'maxRecordsPerObject'>,
    onProgress?: ScanOptions['onProgress'],
  ): Promise<SchemaScanResult> {
    this.emitEvent({ type: 'scan-started', timestamp: new Date().toISOString() });
    const result = await this.deps.schemaScanner.scan(
      sourceConn,
      targetConn,
      config.selectedObjects,
      config.includeStandardObjects,
      {
        ...(config.maxDepth !== undefined ? { maxDepth: config.maxDepth } : {}),
        ...(config.maxObjects !== undefined ? { maxObjects: config.maxObjects } : {}),
        // A config's 0 says none was asked: the scanner's own bound holds.
        ...(config.maxRecordsPerObject !== undefined && config.maxRecordsPerObject > 0
          ? { maxRecordsPerObject: config.maxRecordsPerObject }
          : {}),
        ...(onProgress ? { onProgress } : {}),
      },
    );
    this.emitEvent({ type: 'scan-completed', timestamp: new Date().toISOString() });
    return result;
  }

  /**
   * Step 2: Build dependency graph from scan results.
   * Converts SchemaScanResult ObjectDescribeResult to GraphObjectDescribe format.
   * @param scanResult - Result from schema scanning.
   * @param batchSize - Batch size for API call estimation.
   * @returns The complete dependency graph.
   */
  buildGraph(scanResult: SchemaScanResult, batchSize?: number): AutopilotGraph {
    const describes = new Map<string, GraphObjectDescribe>();

    for (const [objectName, objDescribe] of scanResult.objectDescribes) {
      const fields: GraphFieldDescribe[] = objDescribe.fields.map((f) => ({
        name: f.name,
        type: f.type,
        nillable: f.nillable,
        referenceTo: f.referenceTo,
        relationshipName: f.relationshipName,
      }));
      describes.set(objectName, { name: objDescribe.name, fields });
    }

    return this.deps.graphBuilder.build(describes, scanResult.recordCounts, batchSize);
  }

  /**
   * Step 3: Build compliance profile and generate anonymization rules.
   * @param framework - The compliance framework to apply.
   * @param piiDetections - PII fields detected by the AI scanner, when one ran.
   * @param detected - PII fields the deterministic detector named
   *   (`detectPersonalFields`). The scanner's add to them and never replace
   *   them: without an AI scan, a profile built from its detections alone had
   *   none, and a GDPR plan anonymized nothing.
   * @returns Profile and rules for anonymization.
   */
  buildCompliance(
    framework: ComplianceFrameworkType,
    piiDetections: PIIFieldDetection[],
    detected: readonly PIIFieldDetection[] = [],
  ): { profile: ComplianceProfile; rules: AnonymizationRule[] } {
    const profile = this.deps.complianceEngine.buildProfile(
      framework,
      withAiDetections(detected, piiDetections),
    );
    const rules = this.deps.complianceEngine.generateRules(profile);
    return { profile, rules };
  }

  /**
   * Step 4: Generate execution plan from graph and compliance data.
   * @param graph - The dependency graph.
   * @param framework - The compliance framework.
   * @param rules - Anonymization rules to include in the plan.
   * @param scope - What the scan copies of each object and leaves out, said
   *   with the plan.
   * @returns A complete execution plan with waves and estimates.
   */
  generatePlan(
    graph: AutopilotGraph,
    framework: ComplianceFrameworkType,
    rules: AnonymizationRule[],
    scope?: AutopilotPlanScope,
  ): ExecutionPlan {
    const notCovered = personalDataNotCovered(
      framework,
      graph.nodes.map((node) => node.objectApiName),
      rules,
    );
    const summary = {
      ...this.deps.complianceEngine.buildSummary(rules),
      ...(notCovered.length > 0 ? { notCovered } : {}),
    };
    const generated = this.deps.planGenerator.generate(graph, framework, summary);
    const plan = scope ? { ...generated, scope } : generated;
    this.emitEvent({ type: 'plan-generated', timestamp: new Date().toISOString() });
    return plan;
  }

  /**
   * Between steps 4 and 5, when a person asks: fit the plan to what its
   * target has left of its data storage, keeping records the run's own order
   * leaves whole (`autopilotFit.ts`). Reads the source — every selected
   * object's lookups, then the parents of the rows kept — and writes nothing,
   * assigns nothing: what still runs is computed from the mute's plan. The
   * plan it answers is met by the run's gate as any plan is, `/limits` read
   * again: a fit is no pass.
   *
   * A source that came to hold more than the plan counted, or parents it did
   * not name, is refused: what was reviewed is what is written.
   *
   * @param sourceConn - Connection to the source org.
   * @param ask - The plan as it stands, and what is asked of it.
   */
  async fitPlan(sourceConn: AutopilotConnection, ask: AutopilotFitAsk): Promise<AutopilotPlanFit> {
    const { scan, graph, plan, rules, mode, budget, maxRecords, onProgress } = ask;
    const { schemaScanner } = this.deps;
    let requestsRead = 0;
    const counted: AutopilotConnection = {
      describe: (objectName) => sourceConn.describe(objectName),
      describeGlobal: () => sourceConn.describeGlobal(),
      query: (soql) => {
        requestsRead++;
        return sourceConn.query(soql);
      },
      ...(sourceConn.queryMore
        ? {
            queryMore: (url: string) => {
              requestsRead++;
              const next = sourceConn.queryMore as NonNullable<AutopilotConnection['queryMore']>;
              return next.call(sourceConn, url);
            },
          }
        : {}),
    };

    // The order the run writes in: its cycles ordered as `writeWave` orders
    // them, from what the target describes of their lookups.
    const lookupsOf = await lookupsOfCycles(graph, ask.describeLookups);
    const order = writeOrderOf(
      plan.waves.map((wave) => wave.objects),
      graph.edges,
      lookupsOf,
    );

    const { selected } = scan.scope;
    const fitLookups = fitLookupsOf(scan.objectDescribes, selected, order);
    const writes = fitWritesOf(order, fitLookups);
    const room = fitRoomOf(ask.automation, ask.mutePlan, writes);
    const rows = await schemaScanner.readFitRows(counted, scan, onProgress);
    const lists = ask.addressListsLeftOut ?? [];
    const leftOut = (objectApiName: ApiName, row: FitRow): boolean =>
      notSentByACopy(objectApiName, row) !== undefined ||
      (objectApiName === EMAIL_RELATION && relationLeftOut(lists, row));

    const chosen = await chooseFitRecords({
      order: order.filter((name) => selected.includes(name)),
      rows,
      planned: scan.recordCounts,
      lookups: fitLookups,
      parents: new Map(
        scan.scope.parents.map(({ objectApiName }) => {
          const personAccounts = scan.personAccounts.get(objectApiName);
          return [
            objectApiName,
            {
              ids: scan.parentIds.get(objectApiName) ?? [],
              ...(personAccounts !== undefined ? { personAccounts } : {}),
            },
          ];
        }),
      ),
      budget,
      room,
      mode,
      ...(maxRecords !== undefined ? { maxRecords } : {}),
      notWritten: leftOut,
      walk: (kept) => schemaScanner.walkFrom(counted, scan, kept, onProgress),
    });

    const unread = room.unread !== undefined ? { automationUnread: room.unread } : {};
    const report: AutopilotFitReport = {
      ...chosen.report,
      requestsRead,
      ...unread,
      ...(ask.mutePlan ? { countedMuted: true as const } : {}),
      ...(maxRecords !== undefined ? { maxTotal: maxRecords } : {}),
    };
    const keptIds = new Map(
      [...chosen.kept].map(([name, kept]) => [name, kept.map((row) => row.Id)] as const),
    );
    const answer = { heldBy: chosen.heldBy, report, keptIds, ...unread };
    if (chosen.cannotFit !== undefined) return { ...answer, cannotFit: chosen.cannotFit };
    if (chosen.heldBy === 'whole') return answer;

    const emailRelationsKept = chosen.kept.get(EMAIL_RELATION as ApiName);
    const fittedScan: SchemaScanResult = {
      ...fittedScanOf(scan, chosen, report),
      ...(emailRelationsKept ? { emailRelationsKept } : {}),
    };
    const fittedGraph = this.buildGraph(fittedScan, ask.batchSize);
    return {
      ...answer,
      fitted: {
        scan: fittedScan,
        graph: fittedGraph,
        plan: withWhatWasReadOf(
          planInWriteOrder(
            this.generatePlan(fittedGraph, plan.complianceFramework, rules, fittedScan.scope),
            fittedGraph.edges,
            lookupsOf,
          ),
          plan,
        ),
        run: runFitOf(fitLookups, fittedScan.parentIds),
      },
    };
  }

  /**
   * Step 5: Execute the plan.
   * @param plan - The execution plan to run.
   * @param graph - The dependency graph (for edge info).
   * @param rules - Anonymization rules to apply during execution.
   * @param recordCounts - Record counts per object.
   * @returns Execution result summary.
   */
  async executePlan(
    plan: ExecutionPlan,
    graph: AutopilotGraph,
    rules: AnonymizationRule[],
    recordCounts: Map<string, number>,
    /**
     * Called as each node settles, while the run is still going.
     *
     * The executor has always emitted these — `node-completed` carries the
     * records written and the API calls it took — and nothing ever subscribed.
     * The whole stream went into the void, so the panel called "live stats"
     * marked every node as processing before the run began, sat in silence for
     * its whole length, and filled in every number at the end. A run of two
     * waves showed "0 / 243 records, 0 / 131 API calls" throughout.
     */
    onNodeSettled?: (event: AutopilotNodeCompletedEvent | AutopilotNodeFailedEvent) => void,
    /**
     * Stops the run between two calls, paused or not: see
     * `AutopilotExecutor.execute`. The result then says it was stopped and
     * which objects it did not write.
     */
    signal?: AbortSignal,
    /**
     * The objects read by id, with the ids — the scan's `parentIds`: of an
     * object that was not selected, only the records the selection
     * references are copied.
     */
    parentIds?: ReadonlyMap<string, readonly string[]>,
    /**
     * Whether the run keeps the emails and phone numbers as read: see
     * `AutopilotRunOptions`. And the two orgs its executor is made for, and
     * the id a pause and a resume name the run by.
     */
    {
      connections,
      runId,
      ...options
    }: AutopilotRunOptions & {
      connections?: AutopilotRunConnections;
      runId?: string;
    } = {},
  ): Promise<ExecutionResult> {
    const totalRecords =
      Array.from(recordCounts.values()).reduce((s, c) => s + c, 0) -
      (options.leftOutOfThePlan ? rowsIn(rowsNotWritten(options.leftOutOfThePlan)) : 0);
    const grappeActive = this.isGrappeActive(totalRecords);
    // One id for the run: the closing event names the run the opening one
    // started, not a second one minted when the executor returns.
    const operationId = `autopilot-${Date.now()}`;

    if (grappeActive) {
      this.deps.onGrappeEvent?.({
        type: 'grappe:started',
        payload: {
          operationId,
          totalPartitions: plan.waves.length,
          totalRecords,
        },
      });
    }

    this.emitEvent({ type: 'execution-started', timestamp: new Date().toISOString() });
    // One executor per execution: pause/skip state is per-run, never shared.
    const executor = this.deps.createExecutor(connections);
    /*
     * `on` hands back its own unsubscribe, and both are called in the `finally`
     * below. The executor is per-run and goes out of scope there, but these two
     * listeners close over the caller's message and its broker, so they are let
     * go explicitly rather than left to the garbage collector's judgement.
     */
    const noUnsubscribe = (): void => {};
    const offCompleted = onNodeSettled
      ? executor.on('node-completed', onNodeSettled)
      : noUnsubscribe;
    const offFailed = onNodeSettled ? executor.on('node-failed', onNodeSettled) : noUnsubscribe;
    // Each wave is one of the run's partitions, said done as it ends with
    // the records its objects settled: only the opening and the closing were
    // sent, and the panel ended a run that had written every wave on
    // "Partitions 0/N". A wave the stop cut short is not said done.
    const offWaves = grappeActive
      ? this.relayWavesAsPartitions(executor, operationId)
      : noUnsubscribe;
    for (const skipped of this.pendingSkips) {
      executor.skip(skipped);
    }
    this.pendingSkips.clear();
    const running = { executor, ...(runId !== undefined ? { runId } : {}) };
    this.runningExecutors.push(running);
    let result: ExecutionResult;
    try {
      result = await executor.execute(
        plan,
        graph.edges,
        rules,
        recordCounts,
        signal,
        parentIds,
        options,
      );
    } finally {
      this.runningExecutors.splice(this.runningExecutors.indexOf(running), 1);
      offCompleted();
      offFailed();
      offWaves();
    }
    // Deliberately after the try, not inside it: neither the completion event
    // nor the grappe:completed below may fire for a run that never finished,
    // whether it threw or came back with what it wrote before it died.
    if (result.fatalError !== undefined) return result;
    this.emitEvent({ type: 'execution-completed', timestamp: new Date().toISOString() });

    if (grappeActive) {
      this.deps.onGrappeEvent?.({
        type: 'grappe:completed',
        payload: {
          operationId,
          totalProcessed: result.totalSuccess + result.totalSkipped,
          totalFailed: result.totalFailure,
        },
      });
    }

    return result;
  }

  /**
   * Relay each wave the executor ends as a partition of the run's grappe,
   * done whole, with the records its objects wrote or had refused; hands
   * back what lets the executor go.
   */
  private relayWavesAsPartitions(executor: AutopilotExecutor, operationId: string): () => void {
    let waves = 0;
    let settled = 0;
    const offCompleted = executor.on('node-completed', (event) => {
      settled += event.successCount + event.failureCount;
    });
    const offFailed = executor.on('node-failed', (event) => {
      settled += event.partialSuccessCount + event.failureCount;
    });
    const offWave = executor.on('wave-completed', () => {
      waves++;
      this.deps.onGrappeEvent?.({
        type: 'grappe:partitionProgress',
        payload: {
          grappeId: `${operationId}-wave-${waves}`,
          percentage: 100,
          processedRecords: settled,
        },
      });
      settled = 0;
    });
    return () => {
      offCompleted();
      offFailed();
      offWave();
    };
  }

  /** Check whether grappe mode should activate based on record count and config. */
  private isGrappeActive(totalRecords: number): boolean {
    const config = this.deps.grappeConfig;
    return !!(
      config?.enabled &&
      this.deps.grappeAdapter &&
      totalRecords >= config.autoActivateThreshold
    );
  }

  /**
   * Step 6: Generate compliance report after execution.
   * @param profile - The compliance profile used.
   * @param rules - Anonymization rules applied.
   * @param recordCounts - Records the run wrote, per object.
   * @param sourceOrgId - Source Salesforce org ID.
   * @param targetOrgId - Target Salesforce org ID.
   * @param totalFieldsScanned - Fields of the plan's objects scanned for PII.
   * @param mayHaveWritten - The objects an insert call of which lost its answer.
   * @returns The compliance report, with the SHA-256 of its entries: a checksum, not a signature.
   */
  generateReport(
    profile: ComplianceProfile,
    rules: AnonymizationRule[],
    recordCounts: Map<string, number>,
    sourceOrgId: string,
    targetOrgId: string,
    totalFieldsScanned: number,
    mayHaveWritten: readonly string[] = [],
  ): ComplianceReport {
    const report = this.deps.complianceEngine.generateReport(
      profile,
      rules,
      recordCounts,
      sourceOrgId,
      targetOrgId,
      totalFieldsScanned,
    );
    // Anonymized in the target: a rule of an object the run wrote no record
    // of wrote nothing, and its field was counted among them.
    const piiFieldsAnonymized = report.entries.filter((e) => e.recordsAnonymized > 0).length;
    const uncounted = mayHaveWritten.filter((name) =>
      report.entries.some((e) => e.objectApiName === name),
    );
    return {
      ...report,
      piiFieldsAnonymized,
      ...(uncounted.length > 0 ? { mayHaveWritten: uncounted } : {}),
    };
  }

  /** The running execution of `runId`, or, naming none, the most recently started one. */
  private runningExecutor(runId?: string): AutopilotExecutor | undefined {
    const running =
      runId === undefined
        ? this.runningExecutors.at(-1)
        : this.runningExecutors.find((one) => one.runId === runId);
    return running?.executor;
  }

  /**
   * Pause the running execution of `runId`, the most recently started one
   * when none is named. Other simultaneous executions keep running; a pause
   * with no such execution in flight is a no-op (it must not leak into the
   * next execution).
   */
  pause(runId?: string): void {
    this.runningExecutor(runId)?.pause();
  }

  /** Resume a paused execution: the one of `runId`, or the most recently started. */
  resume(runId?: string): void {
    this.runningExecutor(runId)?.resume();
  }

  /**
   * Skip an object during execution. Targets the most recently started
   * running execution; when nothing is running the skip is held and applied
   * to the next execution only (see {@link pendingSkips}).
   * @param objectApiName - The object to skip.
   */
  skip(objectApiName: string): void {
    const running = this.runningExecutor();
    if (running) {
      running.skip(objectApiName);
      return;
    }
    this.pendingSkips.add(objectApiName);
  }
}
