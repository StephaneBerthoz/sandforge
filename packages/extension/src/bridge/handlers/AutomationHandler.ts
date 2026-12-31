import { userInfo } from 'node:os';

import type {
  AuditOutcome,
  BaseMessage,
  PipelineApprovalRecord,
  PipelineDefinition,
  PipelineExportOutcome,
  PipelineHistoryEntry,
  PipelineOutsideStatus,
  PipelineRewindGrantResponse,
  PipelineRewindStepInfo,
  PipelineHistoryStep,
  PipelineRun,
  PipelineStepResult,
  PipelineStepUpdate,
  SyncConfig,
  SyncExecutionResult,
  TriggerType,
} from '@sandforge/shared';
import {
  TRIGGERED_RUN_PREFIX,
  pipelineRewindStepConfigSchema,
  orgDisplayName,
} from '@sandforge/shared';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import {
  buildResponse,
  sendOperationStarted,
  sendOperationProgress,
  sendOperationCompleted,
  sendOperationFailed,
  type OperationFailureContext,
} from './HandlerTypes.js';
import type {
  PipelineMarketplace,
  PipelineTemplate,
} from '../../modules/automation/PipelineMarketplace.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { listLive } from './liveRun.js';
import type { PipelineOrchestrator } from '../../modules/automation/PipelineOrchestrator.js';
import { PipelineTriggerScheduler } from '../../modules/automation/PipelineTriggerScheduler.js';
import type {
  AutomaticTrigger,
  NoticedRefresh,
  TriggerReport,
  TriggeredStart,
} from '../../modules/automation/PipelineTriggerScheduler.js';
import { memoryTriggerClaims } from '../../modules/automation/TriggerClaims.js';
import type { RunHolder, TriggerClaims } from '../../modules/automation/TriggerClaims.js';
import {
  validatePayload,
  pipelineApprovalPayloadSchema,
  pipelineRunPayloadSchema,
  pipelineSavePayloadSchema,
  pipelineDeletePayloadSchema,
  pipelineRewindGrantPayloadSchema,
  pipelineRewindRevokePayloadSchema,
  pipelineRewindStepsPayloadSchema,
  marketplaceListPayloadSchema,
  marketplaceInstallPayloadSchema,
  savedPipelineSchema,
  payloadIssueList,
  payloadIssues,
  pipelineExportPayloadSchema,
  pipelineRunsOutsideSchema,
} from '../validatePayload.js';
import type { StepExecutor } from '../../modules/automation/StepExecutor.js';
import {
  acquirePipelineRunLock,
  defaultPipelinesRoot,
  pipelineLockTakenOverLine,
  pipelineRunningRefusal,
  type PipelineRunLockHolder,
} from '../../modules/automation/PipelineRunLock.js';
import { cliRunHistory, type CliRunHistoryReader } from '../../modules/automation/cliRunHistory.js';
import {
  buildPipelineExport,
  pipelineExportDigest,
  type ExportedOrgSource,
  type PipelineExportInput,
} from '../../modules/automation/pipelineExport.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import { SeedTemplateStore } from '../../modules/seed/SeedTemplateStore.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { PIPELINE_TEMPLATES } from '../templates/pipelineTemplates.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { sendHandlerError } from './HandlerTypes.js';
import {
  describeMaskingTemplates,
  describeSeedTemplates,
  describeSyncConfigs,
  registerPipelineSteps,
  rewindStepInfo,
} from './pipelineSteps.js';
import type { ApprovalAsk, PipelineStepRunners, RewindCheckpoint } from './pipelineSteps.js';
import { RewindGrants, digestOf } from '../../modules/automation/RewindGrants.js';
import type { GivenAnswer } from '../../core/precheck/ProductionGuard.js';
import { ApprovalGate } from '../../modules/automation/ApprovalGate.js';
import {
  RUN_NOT_CONFIRMED,
  actsNotConfirmed,
  notConfirmedWords,
} from '../../modules/automation/runConfirmation.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';
import { AuditTrailStore, auditUserKey } from '../../modules/audit/auditTrail.js';

/**
 * How many runs the history keeps. Each entry carries the definition that ran,
 * so an unbounded log would grow the workspace state file on every run.
 */
const HISTORY_LIMIT = 50;

/** What the composition root hands the triggers when it starts them. */
export interface PipelineTriggerWiring {
  /** Tells the user of a start a trigger missed, and of a run a trigger started that failed. */
  report(report: TriggerReport): void;
  /**
   * What the open VS Code windows share about runs. Left out, the claims are
   * this window's alone.
   */
  claims?: TriggerClaims;
}

/** How a trigger names what started a run, in the refusal a busy pipeline answers with. */
const STARTED_BY: Readonly<Record<TriggerType, string>> = {
  manual: 'by hand',
  schedule: 'by its schedule',
  sandbox_refresh: 'by a sandbox refresh',
  event: 'by an event',
  webhook: 'by a webhook',
  deployment_complete: 'by a deployment',
};

/** Why a run from the page is refused while another run of the pipeline is going. */
function busyRefusal(pipelineName: string, running: RunHolder): string {
  return (
    `Pipeline "${pipelineName}" is already running: the run started ${STARTED_BY[running.triggeredBy]} ` +
    `at ${running.startedAt} has not ended. A pipeline runs once at a time.`
  );
}

/**
 * One step of a run as the history keeps it: its name, type, status, how long
 * it ran and what it did or why it failed — not its output, which can be the
 * counts of a whole comparison.
 */
function historyStep(result: PipelineStepResult): PipelineHistoryStep {
  return {
    stepName: result.stepName,
    stepType: result.stepType,
    status: result.status,
    ...(result.duration !== undefined ? { duration: result.duration } : {}),
    ...(result.summary !== undefined ? { summary: result.summary } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(result.approval !== undefined ? { approval: result.approval } : {}),
  };
}

/** How an Approval step's end reads in the audit trail. */
const APPROVAL_OUTCOME: Readonly<Record<PipelineApprovalRecord['decision'], AuditOutcome>> = {
  approved: 'success',
  rejected: 'stopped',
  timedOut: 'stopped',
  cancelled: 'cancelled',
};

/**
 * Who answers an Approval step in this window: the account VS Code runs
 * under, as the audit trail names a user — a short hash, never the name,
 * which often is a person's. Undefined when the account cannot be read.
 */
function localUserKey(): string | undefined {
  try {
    return auditUserKey(userInfo().username);
  } catch {
    return undefined;
  }
}

/**
 * A run's time budget, held while an Approval step waits for a person and
 * while a Sync step's run goes on.
 */
interface RunBudget {
  /** Start counting: the run starts. */
  start(): void;
  /** Stop counting: an Approval step waits. */
  hold(): void;
  /** Count again from where it stopped. */
  resume(): void;
  /** The run is over: never expire. */
  end(): void;
}

/**
 * Call `expire` once, when `ms` of the run have passed since `start` — not
 * counting the time the budget was held.
 * @param ms - The budget
 * @param expire - What the end of the budget does
 */
function runBudget(ms: number, expire: () => void): RunBudget {
  let left = ms;
  let since = 0;
  let started = false;
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = (): void => {
    if (over) return;
    over = true;
    expire();
  };
  const count = (): void => {
    since = Date.now();
    timer = setTimeout(fire, left);
  };
  return {
    start() {
      if (started) return;
      started = true;
      count();
    },
    hold() {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      left = Math.max(0, left - (Date.now() - since));
    },
    resume() {
      if (!started || over || timer !== undefined) return;
      count();
    },
    end() {
      over = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** What one run hands the steps besides the module flows: who it is, and its time budget. */
interface RunWiring {
  /** The run's operation id: an Approval step's question is matched to the run by it. */
  operationId: string;
  /**
   * Called with true while a step whose time is bounded elsewhere runs — an
   * Approval step waiting for its answer, a Sync step's run — and with false
   * once it ends.
   */
  holdBudget: (held: boolean) => void;
  /** How the run was started: a rewind records it in the audit trail. */
  triggeredBy?: TriggerType;
  /**
   * A dry run: the steps that write say what they would do
   * ({@link PipelineDryRunApplier}), and neither the history nor the audit
   * trail keeps the run.
   */
  dryRun?: boolean;
}

/**
 * What turns a run into a dry run, on the steps registered for it: each step
 * that writes says what it would do instead, through the module flows'
 * previews; the steps that read run as they are. Given the step executor and
 * the module flows the steps were registered with.
 */
export type PipelineDryRunApplier = (
  stepExecutor: StepExecutor,
  runners: PipelineStepRunners,
) => void | Promise<void>;

/** Why a dry run is refused in a host that cannot make one: nothing is run for real in its place. */
const DRY_RUN_UNAVAILABLE =
  'A simulation of a pipeline is not available here: nothing ran. Run it, or simulate it again ' +
  'once SandForge has finished starting.';

/** A lock that holds nothing: a run of a pipeline with no id, or one whose lock file could not be made. */
const NO_LOCK = { release: (): void => undefined };

/** The steps a pipeline holds as saved, read loosely: a step may carry no id, or no config. */
type SavedSteps = ReadonlyArray<{ id?: unknown; type?: unknown; config?: unknown; name?: unknown }>;

/** The Rewind steps of `steps`, with the id each was saved under. */
function rewindStepsOf(steps: SavedSteps): Array<{ id: string; config: Record<string, unknown> }> {
  return steps.flatMap((step) =>
    step.type === 'rewind' && typeof step.id === 'string' && step.id !== ''
      ? [
          {
            id: step.id,
            config:
              typeof step.config === 'object' && step.config !== null
                ? (step.config as Record<string, unknown>)
                : {},
          },
        ]
      : [],
  );
}

/** Message types handled by AutomationHandler. */
const AUTOMATION_TYPES = new Set([
  'pipeline:execute',
  'pipeline:templates',
  'pipeline:list',
  'pipeline:history',
  'pipeline:save',
  'pipeline:delete',
  'pipeline:approval',
  'pipeline:sync-configs',
  'pipeline:seed-templates',
  'pipeline:masking-templates',
  'pipeline:rewind-steps',
  'pipeline:rewind-grant',
  'pipeline:rewind-revoke',
  'pipeline:export',
  'marketplace:list',
  'marketplace:install',
]);

/**
 * Domain handler for automation and pipeline-related webview-to-extension messages.
 *
 * Manages pipeline execution, predefined templates, and the pipeline marketplace.
 */
export class AutomationHandler implements DomainHandler {
  private pipelineMarketplace?: PipelineMarketplace;
  /** The module flows the Backup, Compare, Pre-check and Notification steps run on. */
  private stepRunners?: PipelineStepRunners;
  /**
   * Which pipelines are running, here and in the other open windows. A run
   * from the page and a run a trigger starts take the same mark, so one
   * pipeline never runs twice at once.
   */
  private claims: TriggerClaims = memoryTriggerClaims();
  /** Starts saved pipelines from their schedules and sandbox refreshes, once started. */
  private scheduler?: PipelineTriggerScheduler;
  /** Tells the user what the triggers did not do; set when they start. */
  private reportTrigger: (report: TriggerReport) => void = () => undefined;
  /** The Approval steps waiting for an answer, in every run of this window; built on first use. */
  private approvalGate?: ApprovalGate;
  /**
   * The saved entries that do not read as a pipeline, by key, with why, as
   * the log was last told: said once, not at every look of the triggers.
   */
  private readonly unreadableSaid = new Map<string, string>();
  /**
   * The Monitor's Live Operations, which list a pipeline run while it goes —
   * one a schedule or a refresh started too, which no page shows — with the
   * Cancel that reaches its registry entry.
   */
  private liveTracker?: LiveOperationTracker;
  /** What makes a run a dry run, once the composition root gives it; until then a dry run is refused. */
  private dryRunApplier?: PipelineDryRunApplier;
  /**
   * The pipelines' folder the run locks and the command line's history are
   * in, in place of the one `SANDFORGE_JOURNAL_DIR` or the home names.
   */
  private pipelinesRootOverride?: string;
  /** The command line's history of each pipeline, read as History is listed; built on first use. */
  private commandLineHistory?: CliRunHistoryReader;
  /** This SandForge's version, in place of the one the host's checkpoint dialogs name. */
  private sandforgeVersion?: string;

  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {}

  /**
   * Inject what makes a run a dry run (`pipeline:execute` with `dryRun`).
   * Without it a dry run is refused, never run for real in its place.
   */
  setDryRunApplier(applier: PipelineDryRunApplier): void {
    this.dryRunApplier = applier;
  }

  /** Keep the run locks and read the command line's history in `root`, in place of the default folder. */
  setPipelinesRoot(root: string): void {
    this.pipelinesRootOverride = root;
    this.commandLineHistory = undefined;
  }

  /** Name `version` as this SandForge's in an export, for a host that has no checkpoint dialogs to say it. */
  setSandforgeVersion(version: string): void {
    this.sandforgeVersion = version;
  }

  /** The pipelines' folder: where the run locks and the command line's history are. */
  private pipelinesRoot(): string {
    return this.pipelinesRootOverride ?? defaultPipelinesRoot();
  }

  /**
   * Take a pipeline's run lock on this machine for a run in the editor: the
   * lock a run from the command line takes too (`PipelineRunLock`). One a run
   * from the command line holds is said; one whose process is gone is taken
   * over and logged. A lock file that cannot be made — a read-only home —
   * holds nothing, logged: the run is still kept apart from the editor's
   * other windows by their shared markers.
   *
   * Hosted by the command line (`sandforge pipeline run`), the lock says so:
   * a page refused by it named a run in VS Code that no window held.
   */
  private takeRunLock(
    pipeline: Pick<PipelineDefinition, 'id' | 'name'>,
    triggeredBy: TriggerType,
    dryRun: boolean,
  ): { release(): void } | { busy: PipelineRunLockHolder } {
    if (typeof pipeline.id !== 'string' || pipeline.id === '') return NO_LOCK;
    try {
      const outcome = acquirePipelineRunLock(this.pipelinesRoot(), pipeline.id, {
        pipelineName: pipeline.name,
        ranFrom: this.deps.services?.runsFrom === 'commandLine' ? 'commandLine' : 'editor',
        triggeredBy,
        ...(dryRun ? { dryRun: true } : {}),
      });
      if ('busy' in outcome) return outcome;
      if (outcome.tookOver) this.deps.log(`[INFO] ${pipelineLockTakenOverLine(outcome.tookOver)}`);
      return outcome.lock;
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] the run lock of pipeline "${pipeline.name}" could not be taken ` +
          `(${extractErrorMessage(err)}): a run from the command line is not kept apart from this one.`,
      );
      return NO_LOCK;
    }
  }

  /** Inject the tracker the Monitor's Live Operations lists runs from. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /**
   * The Approval steps' gate: the question goes to a VS Code notification and,
   * for a run the page started, beside the step on the page, which is told
   * the step waits on `pipeline:step`.
   */
  private approvals(): ApprovalGate {
    const services = this.deps.services;
    this.approvalGate ??= new ApprovalGate({
      ...(services?.askApproval ? { ask: services.askApproval } : {}),
      announce: (question) =>
        this.postStepUpdate({
          operationId: question.operationId,
          stepId: question.stepId,
          status: 'running',
          approval: {
            ...(question.message ? { message: question.message } : {}),
            expiresAt: question.expiresAt,
          },
        }),
      tooLate: (question) => services?.approvalTooLate?.(question),
      who: localUserKey,
    });
    return this.approvalGate;
  }

  /**
   * Put an Approval step's question for one run, hold the run's time budget
   * while it waits, and record the answer in the audit trail.
   */
  private async askApproval(
    ask: ApprovalAsk,
    signal: AbortSignal | undefined,
    run: RunWiring,
  ): Promise<PipelineApprovalRecord> {
    run.holdBudget(true);
    try {
      const record = await this.approvals().ask({ ...ask, operationId: run.operationId }, signal);
      // A dry run keeps nothing in the audit trail.
      if (!run.dryRun) this.recordApproval(ask, record, run.operationId);
      return record;
    } finally {
      run.holdBudget(false);
    }
  }

  /**
   * Run `work` with the run's time budget held: a Seed, an Anonymize, a
   * Checkpoint or a Rewind step's run, which has its own Stop in Live
   * Operations and its own progress, as Sync's (see {@link runSyncUntimed}).
   * The pipeline's own cancel still reaches it, through the step's signal.
   */
  private async untimed<T>(work: () => Promise<T>, run: RunWiring): Promise<T> {
    run.holdBudget(true);
    try {
      return await work();
    } finally {
      run.holdBudget(false);
    }
  }

  /** The confirmations of Rewind steps kept on this machine. */
  private rewindGrants(): RewindGrants {
    return new RewindGrants(this.deps.configStore);
  }

  /**
   * Run a Sync step's configuration with the run's time budget held.
   *
   * Sync's run has its own Pause and Cancel, in Live Operations and on the
   * Sync page, and its progress. Counted against `sandforge.pipeline.timeout`
   * — five minutes unless set — a Sync step longer than that was cancelled by
   * the pipeline part way, its records half written. The pipeline's own cancel
   * still reaches it: `signal` is the step's, which the run's cancel aborts.
   */
  private async runSyncUntimed(
    runSync: NonNullable<PipelineStepRunners['runSync']>,
    config: SyncConfig,
    answer: GivenAnswer,
    signal: AbortSignal | undefined,
    run: RunWiring,
  ): Promise<SyncExecutionResult> {
    run.holdBudget(true);
    try {
      return await runSync(config, answer, signal);
    } finally {
      run.holdBudget(false);
    }
  }

  /**
   * Write an Approval step's answer to the audit trail, beside the runs that
   * wrote to an org: who answered it, when, where, and what. When it stands
   * before a Sync step, it is the answer Production Guard took. Not written
   * while `safety.auditLogging` is off, the switch that keeps the guard's
   * decisions out of the trail.
   */
  private recordApproval(
    ask: ApprovalAsk,
    record: PipelineApprovalRecord,
    operationId: string,
  ): void {
    try {
      const kept =
        this.deps.services?.getSandforgeSetting?.<boolean>('safety.auditLogging', true) !== false;
      if (!kept) return;
      new AuditTrailStore(this.deps.configStore).append({
        id: crypto.randomUUID(),
        action: 'pipeline_approval',
        module: 'automation',
        operationId,
        outcome: APPROVAL_OUTCOME[record.decision],
        objects: [],
        details: {
          pipeline: ask.pipelineName ?? '',
          step: ask.stepName,
          decision: record.decision,
          ...(record.via ? { via: record.via } : {}),
          ...(record.by ? { answeredBy: record.by } : {}),
        },
        timestamp: record.at,
      });
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] audit trail: approval of run ${operationId} was not recorded — ${extractErrorMessage(err)}`,
      );
    }
  }

  /** Inject pipeline marketplace service. */
  setPipelineMarketplace(marketplace: PipelineMarketplace): void {
    this.pipelineMarketplace = marketplace;
  }

  /**
   * Inject the module flows the org steps run on. Without them — a host that
   * builds this handler alone — those steps have no handler and are refused
   * before the run, as they were before they could run at all.
   */
  setStepRunners(runners: PipelineStepRunners): void {
    this.stepRunners = runners;
  }

  /**
   * Start firing the schedule and sandbox refresh triggers of the saved
   * pipelines. Called once by the composition root; until then, and in a host
   * that never calls it, a trigger starts nothing and its status says so.
   */
  startTriggers(wiring: PipelineTriggerWiring): void {
    if (wiring.claims) this.claims = wiring.claims;
    this.reportTrigger = wiring.report;
    this.triggerScheduler().start();
  }

  /** Stop firing triggers. A run already going ends on its own. */
  stopTriggers(): void {
    this.scheduler?.stop();
  }

  /**
   * A refresh of a registered sandbox was noticed: start the pipelines whose
   * trigger waits for it.
   */
  noticeSandboxRefresh(refresh: NoticedRefresh): Promise<void> {
    return this.scheduler?.onSandboxRefresh(refresh) ?? Promise.resolve();
  }

  /** The trigger scheduler, built on first use: the pipeline list asks it for the statuses. */
  private triggerScheduler(): PipelineTriggerScheduler {
    this.scheduler ??= new PipelineTriggerScheduler({
      pipelines: () => this.savedPipelines(),
      problems: (pipeline) => this.pipelineProblems(pipeline),
      org: (orgId) => {
        const org = this.deps.orgManager.getOrg(orgId);
        return org
          ? { name: orgDisplayName(org, org.id), sandbox: org.orgType === 'Sandbox' }
          : undefined;
      },
      start: (pipeline, triggeredBy) =>
        inItsOwnRun(() => this.startTriggeredRun(pipeline, triggeredBy)),
      record: (entry) => this.recordEntry(entry),
      store: this.deps.configStore,
      claims: {
        // Read through the handler: the composition root may hand over the
        // shared claims after the scheduler was built for a status.
        claim: (key) => this.claims.claim(key),
        hold: (pipelineId, holder) => this.claims.hold(pipelineId, holder),
        prune: (ageMs) => this.claims.prune(ageMs),
      },
      report: (report) => this.reportTrigger(report),
      log: this.deps.log,
    });
    return this.scheduler;
  }

  /**
   * The saved pipelines a trigger can start. An entry that does not read as a
   * pipeline — written by an older release, or imported — is left out, and
   * the log says which and why, once: it was left out in silence, and its
   * schedule never ran with nothing anywhere to say so.
   */
  private savedPipelines(): PipelineDefinition[] {
    const saved = this.deps.configStore.getByCategory('pipelines');
    const unreadable = new Map<string, string>();
    const pipelines = Object.entries(saved).flatMap(([key, value]) => {
      const parsed = savedPipelineSchema.safeParse(value);
      if (parsed.success) return [parsed.data as unknown as PipelineDefinition];
      unreadable.set(key, payloadIssues(parsed.error));
      return [];
    });
    for (const [key, issue] of unreadable) {
      if (this.unreadableSaid.get(key) === issue) continue;
      const name = (saved[key] as { name?: unknown } | null)?.name;
      this.deps.log(
        `[pipeline-triggers] saved pipeline ${typeof name === 'string' ? `"${name}"` : key} is ` +
          `not scheduled: it does not read as a pipeline (${issue}).`,
      );
    }
    this.unreadableSaid.clear();
    for (const [key, issue] of unreadable) this.unreadableSaid.set(key, issue);
    return pipelines;
  }

  /** Why a pipeline would be refused before its first step: what a trigger checks before it arms. */
  private async pipelineProblems(pipeline: PipelineDefinition): Promise<string[]> {
    const orchestrator = await this.buildOrchestrator(undefined, pipeline);
    return orchestrator.check(pipeline);
  }

  /**
   * Start a run a trigger asked for, unless a run of the pipeline is going.
   * The pipeline is held before anything is awaited, so two triggers firing
   * together cannot both start it.
   */
  private startTriggeredRun(
    pipeline: PipelineDefinition,
    triggeredBy: AutomaticTrigger,
  ): TriggeredStart {
    const hold = this.claims.hold(pipeline.id, {
      startedAt: new Date().toISOString(),
      triggeredBy,
    });
    if ('busy' in hold) return { started: false, busy: hold.busy };
    // A run from the command line of this machine — a launcher the schedule
    // was handed over to — holds the pipeline as a run of a window does.
    const lock = this.takeRunLock(pipeline, triggeredBy, false);
    if ('busy' in lock) {
      hold.release();
      this.deps.log(`[pipeline-triggers] ${pipelineRunningRefusal(lock.busy, pipeline.name)}`);
      return {
        started: false,
        busy: { startedAt: lock.busy.acquiredAt, triggeredBy: lock.busy.triggeredBy },
      };
    }
    const operationId = `${TRIGGERED_RUN_PREFIX}${crypto.randomUUID()}`;
    const run = this.runPipeline(pipeline, {}, triggeredBy, operationId)
      .catch((err: unknown) => {
        // Nobody waits on this run: the operation messages and the log are
        // where its failure is read, and the trigger's report says it.
        this.deps.log(
          `[ERR] ${triggeredBy} run of "${pipeline.name}": ${extractErrorMessage(err)}`,
        );
        sendOperationFailed(this.deps, operationId, extractErrorMessage(err), false, {
          context: { module: 'automation', operation: 'pipeline:execute' },
        });
        throw err;
      })
      .finally(() => {
        lock.release();
        hold.release();
      });
    return { started: true, run };
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!AUTOMATION_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'pipeline:execute':
        await this.handlePipelineRun(msg);
        return true;
      case 'pipeline:templates':
        this.handlePipelineTemplates(msg);
        return true;
      case 'pipeline:list':
        await this.handlePipelineList(msg);
        return true;
      case 'pipeline:history':
        this.handlePipelineHistory(msg);
        return true;
      case 'pipeline:save':
        this.handlePipelineSave(msg);
        return true;
      case 'pipeline:delete':
        this.handlePipelineDelete(msg);
        return true;
      case 'pipeline:approval':
        this.handlePipelineApproval(msg);
        return true;
      case 'pipeline:sync-configs':
        this.handleSyncConfigs(msg);
        return true;
      case 'pipeline:seed-templates':
        this.handleSeedTemplates(msg);
        return true;
      case 'pipeline:masking-templates':
        this.handleMaskingTemplates(msg);
        return true;
      case 'pipeline:rewind-steps':
        await this.handleRewindSteps(msg);
        return true;
      case 'pipeline:rewind-grant':
        await this.handleRewindGrant(msg);
        return true;
      case 'pipeline:rewind-revoke':
        this.handleRewindRevoke(msg);
        return true;
      case 'pipeline:export':
        await this.handlePipelineExport(msg);
        return true;
      case 'marketplace:list':
        this.handleMarketplaceList(msg);
        return true;
      case 'marketplace:install':
        this.handleMarketplaceInstall(msg);
        return true;
      default:
        return false;
    }
  }

  private async handlePipelineRun(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(pipelineRunPayloadSchema, msg, 'pipeline:error', this.deps);
    if (!parsed) return;
    const payload = parsed;
    // The request's own id, as Seed and Sync use theirs: the page matches the
    // `pipeline:step` updates to its own run by it, and cancels the run by it
    // on `execution:abort`.
    const operationId = msg.id;
    const failure: OperationFailureContext = { module: 'automation', operation: msg.type };
    const pipeline = payload.pipeline as unknown as PipelineDefinition;
    const dryRun = payload.dryRun === true;
    if (dryRun && (!this.dryRunApplier || !this.stepRunners)) {
      sendHandlerError(
        this.deps,
        'pipeline:execute',
        'pipeline:error',
        msg,
        new Error(DRY_RUN_UNAVAILABLE),
        { code: 'DRY_RUN_UNAVAILABLE', retryable: true },
      );
      return;
    }

    // The steps that write over or delete were asked about before the first
    // one, by the page or the command line: masking starts on no click alone.
    const unasked = dryRun
      ? []
      : actsNotConfirmed(pipeline.steps, payload.confirmed, (id) =>
          this.stepRunners?.savedSyncConfig?.(id),
        );
    if (unasked.length > 0) {
      sendHandlerError(
        this.deps,
        'pipeline:execute',
        'pipeline:error',
        msg,
        new Error(notConfirmedWords(pipeline.name, unasked)),
        { code: RUN_NOT_CONFIRMED, retryable: true },
      );
      return;
    }

    // One run of a pipeline at a time: a run its schedule started, in this
    // window or another, holds it until it ends. A definition sent with no id
    // is no saved pipeline, and nothing else can be running it.
    const hold =
      typeof pipeline.id === 'string' && pipeline.id !== ''
        ? this.claims.hold(pipeline.id, {
            startedAt: new Date().toISOString(),
            triggeredBy: 'manual',
          })
        : { release: () => undefined };
    if ('busy' in hold) {
      sendHandlerError(
        this.deps,
        'pipeline:execute',
        'pipeline:error',
        msg,
        new Error(busyRefusal(pipeline.name, hold.busy)),
        { code: 'PIPELINE_RUNNING', retryable: true },
      );
      return;
    }
    // And one run on this machine: a run from the command line holds it too.
    const lock = this.takeRunLock(pipeline, 'manual', dryRun);
    if ('busy' in lock) {
      hold.release();
      sendHandlerError(
        this.deps,
        'pipeline:execute',
        'pipeline:error',
        msg,
        new Error(pipelineRunningRefusal(lock.busy, pipeline.name)),
        { code: 'PIPELINE_RUNNING', retryable: true },
      );
      return;
    }

    try {
      const result = await this.runPipeline(
        pipeline,
        payload.variables ?? {},
        'manual',
        operationId,
        { dryRun },
      );
      const response = buildResponse(this.deps, msg, 'pipeline:run:response', {
        ...(result as unknown as Record<string, unknown>),
        ...(dryRun ? { dryRun: true } : {}),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      // The page waits on this request, and `operation:failed` does not answer
      // it: it reaches every panel, correlated to no request. Without the
      // correlated `pipeline:error` the page held Run in its running state
      // until a deadline of its own.
      sendHandlerError(this.deps, 'pipeline:execute', 'pipeline:error', msg, err);
      sendOperationFailed(this.deps, operationId, extractErrorMessage(err), false, {
        context: failure,
      });
    } finally {
      lock.release();
      hold.release();
    }
  }

  /**
   * The page's answer to an Approval step of the run it started. One that
   * comes after the step was answered, or gave up, changes nothing.
   */
  private handlePipelineApproval(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(pipelineApprovalPayloadSchema, msg, 'pipeline:error', this.deps);
    if (!parsed) return;
    const taken = this.approvals().answer(
      parsed.operationId,
      parsed.stepId,
      parsed.decision,
      'page',
    );
    if (!taken) {
      this.deps.log(`[WARN] pipeline:approval for a step that no longer waits: ${parsed.stepId}`);
    }
  }

  /**
   * The checkpoints the Rewind steps of `pipeline` name, as read from this
   * machine, by id: what a check reads them as, synchronously. Empty for a
   * pipeline with no Rewind step, and where no checkpoint can be read.
   */
  private async checkpointsOf(
    pipeline: Pick<PipelineDefinition, 'steps'> | undefined,
  ): Promise<Map<string, RewindCheckpoint>> {
    const read = new Map<string, RewindCheckpoint>();
    const readCheckpoint = this.stepRunners?.readCheckpoint;
    if (!pipeline || !readCheckpoint) return read;
    for (const step of rewindStepsOf(pipeline.steps as SavedSteps)) {
      const parsed = pipelineRewindStepConfigSchema.safeParse(step.config);
      if (!parsed.success || read.has(parsed.data.checkpointId)) continue;
      try {
        read.set(parsed.data.checkpointId, await readCheckpoint(parsed.data.checkpointId));
      } catch (err: unknown) {
        // Left to the run, which reads it again and says why it cannot.
        this.deps.log(
          `[WARN] checkpoint ${parsed.data.checkpointId} not read for a check: ${extractErrorMessage(err)}`,
        );
      }
    }
    return read;
  }

  /**
   * Take back the confirmations of Rewind steps left void: their pipeline no
   * longer saved, or their checkpoint no longer kept here. Each is named in
   * the log. Called as the pipelines are listed, and as the checkpoints kept
   * here change.
   */
  async revokeVoidGrants(): Promise<void> {
    try {
      const readCheckpoint = this.stepRunners?.readCheckpoint;
      const revoked = await this.rewindGrants().revokeVoid(
        readCheckpoint
          ? async (checkpointId) => (await readCheckpoint(checkpointId)).kept
          : undefined,
      );
      for (const grant of revoked) {
        this.deps.log(
          `[INFO] the confirmation of Rewind step ${grant.stepId} of pipeline ${grant.pipelineId} ` +
            `was taken back: its pipeline is no longer saved, or its checkpoint ${grant.checkpointId} ` +
            'is no longer kept',
        );
      }
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] confirmations of Rewind steps not checked: ${extractErrorMessage(err)}`,
      );
    }
  }

  /** The saved pipeline `pipelineId` as stored, read as a pipeline; undefined when none reads. */
  private savedPipeline(pipelineId: string): PipelineDefinition | undefined {
    const parsed = savedPipelineSchema.safeParse(
      this.deps.configStore.get<unknown>(`pipeline:saved:${pipelineId}`),
    );
    return parsed.success ? (parsed.data as unknown as PipelineDefinition) : undefined;
  }

  /**
   * A Rewind step of a saved pipeline as the page is told of it (see
   * {@link PipelineRewindStepInfo}), with its checkpoint as read from this
   * machine; none for a configuration that names none, or where no
   * checkpoint can be read.
   */
  private async describeRewindStep(
    pipelineId: string,
    step: { id: string; config: Record<string, unknown> },
  ): Promise<{ info: PipelineRewindStepInfo; checkpoint?: RewindCheckpoint }> {
    const runners = this.stepRunners;
    const parsed = pipelineRewindStepConfigSchema.safeParse(step.config);
    const checkpoint =
      parsed.success && runners?.readCheckpoint
        ? await runners.readCheckpoint(parsed.data.checkpointId)
        : undefined;
    const grant = this.rewindGrants().get(pipelineId, step.id);
    // Taken back by a save that changed the step, it matches nothing again.
    const kept = grant
      ? {
          grantedAt: grant.grantedAt,
          matches: grant.takenBackAt === undefined && digestOf(step.config) === grant.digest,
        }
      : undefined;
    if (!runners) {
      // No checkpoint can be read where Checkpoints are not wired in.
      return {
        info: {
          stepId: step.id,
          valid: false,
          why: 'missing',
          ...(kept ? { granted: { at: kept.grantedAt, digestMatches: kept.matches } } : {}),
        },
      };
    }
    return {
      info: rewindStepInfo(runners, step, checkpoint, kept),
      ...(checkpoint ? { checkpoint } : {}),
    };
  }

  /**
   * The Rewind steps of a saved pipeline, as this machine sees them: whether
   * each can rewind, and whether it is confirmed for its configuration as
   * saved. None for a pipeline that is not saved.
   */
  private async handleRewindSteps(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      pipelineRewindStepsPayloadSchema,
      msg,
      'pipeline:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const saved = this.savedPipeline(parsed.pipelineId);
      const steps: PipelineRewindStepInfo[] = [];
      for (const step of rewindStepsOf((saved?.steps ?? []) as SavedSteps)) {
        steps.push((await this.describeRewindStep(parsed.pipelineId, step)).info);
      }
      const response = buildResponse(this.deps, msg, 'pipeline:rewind-steps:response', {
        pipelineId: parsed.pipelineId,
        steps,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} (${steps.length} Rewind steps)`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:rewind-steps', 'pipeline:error', msg, err);
    }
  }

  /**
   * Confirm a Rewind step of a saved pipeline, as the person typed below its
   * preview. The step is read from the pipeline as saved, never from the
   * page; `typed` is compared with the org's alias — its username when it has
   * none — character for character; the checkpoint has to be kept here, can
   * be rewound to, and be of the org the step names, by its Organization Id.
   * Only then is the confirmation kept, on this machine, bound to the step's
   * configuration as saved. Nothing is kept on a refusal.
   */
  private async handleRewindGrant(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      pipelineRewindGrantPayloadSchema,
      msg,
      'pipeline:error',
      this.deps,
    );
    if (!parsed) return;
    const { pipelineId, stepId, typed } = parsed;
    const respond = (payload: PipelineRewindGrantResponse['payload']): void => {
      const response = buildResponse(this.deps, msg, 'pipeline:rewind-grant:response', payload);
      this.deps.broker.postToWebview(response);
      this.deps.log(
        `[TX] ${response.type} ${payload.granted ? 'granted' : `refused ${payload.code}`}`,
      );
    };
    const refuse = (
      code: Extract<PipelineRewindGrantResponse['payload'], { granted: false }>['code'],
      extra: { why?: PipelineRewindStepInfo['why']; reason?: string } = {},
    ): void =>
      respond({
        granted: false,
        pipelineId,
        stepId,
        code,
        ...(extra.why !== undefined ? { why: extra.why } : {}),
        ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
      });
    try {
      const saved = this.savedPipeline(pipelineId);
      const step = rewindStepsOf((saved?.steps ?? []) as SavedSteps).find(
        (candidate) => candidate.id === stepId,
      );
      if (!step) return refuse('NOT_SAVED');
      const config = pipelineRewindStepConfigSchema.safeParse(step.config);
      if (!config.success) {
        return refuse('CONFIG_INVALID', { reason: config.error.issues[0]?.message ?? '' });
      }
      const org = this.deps.orgManager.getOrg(config.data.orgId);
      if (!org) return refuse('ORG_UNKNOWN');
      // As the Checkpoints page's confirmation reads it: the alias, or the
      // username of an org that has none, exactly as registered.
      if (typed !== orgDisplayName(org)) return refuse('TYPED_MISMATCH');
      const { info, checkpoint } = await this.describeRewindStep(pipelineId, step);
      if (!info.valid) return refuse('CHECKPOINT_INVALID', { why: info.why ?? 'missing' });
      if (!checkpoint?.kept || checkpoint.organizationId === undefined) {
        return refuse('CHECKPOINT_INVALID', { why: 'missing' });
      }
      const grantedBy = localUserKey();
      this.rewindGrants().write({
        pipelineId,
        stepId,
        organizationId: checkpoint.organizationId,
        checkpointId: config.data.checkpointId,
        digest: digestOf(step.config) ?? '',
        grantedAt: new Date().toISOString(),
        ...(grantedBy !== undefined ? { grantedBy } : {}),
      });
      this.deps.log(
        `[INFO] pipeline:rewind-grant: Rewind step ${stepId} of pipeline ${pipelineId} confirmed ` +
          `for ${orgDisplayName(org)}, to checkpoint ${config.data.checkpointId}`,
      );
      respond({
        granted: true,
        pipelineId,
        stepId,
        step: (await this.describeRewindStep(pipelineId, step)).info,
      });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:rewind-grant', 'pipeline:error', msg, err);
    }
  }

  /** Take back a Rewind step's confirmation: the step no longer runs until it is confirmed again. */
  private handleRewindRevoke(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      pipelineRewindRevokePayloadSchema,
      msg,
      'pipeline:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const revoked = this.rewindGrants().revoke(parsed.pipelineId, parsed.stepId);
      const response = buildResponse(this.deps, msg, 'pipeline:rewind-revoke:response', {
        pipelineId: parsed.pipelineId,
        stepId: parsed.stepId,
        revoked,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} revoked=${revoked}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:rewind-revoke', 'pipeline:error', msg, err);
    }
  }

  /** The Seed templates a Seed step can run, each with whether it reads and holds an AI rule. */
  private handleSeedTemplates(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const templates = this.stepRunners ? describeSeedTemplates(this.stepRunners) : [];
      const response = buildResponse(this.deps, msg, 'pipeline:seed-templates:response', {
        templates,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} (${templates.length} templates)`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:seed-templates', 'pipeline:error', msg, err);
    }
  }

  /** The masking templates an Anonymize step can run, with the objects their rules name. */
  private handleMaskingTemplates(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const templates = this.stepRunners ? describeMaskingTemplates(this.stepRunners) : [];
      const response = buildResponse(this.deps, msg, 'pipeline:masking-templates:response', {
        templates,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} (${templates.length} templates)`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:masking-templates', 'pipeline:error', msg, err);
    }
  }

  /**
   * The saved Sync configurations a Sync step can run, each with whether it
   * reads and what Production Guard does with a run of it: what the page
   * checks a Sync step against before Run.
   */
  private handleSyncConfigs(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const configs = this.stepRunners ? describeSyncConfigs(this.stepRunners) : [];
      const response = buildResponse(this.deps, msg, 'pipeline:sync-configs:response', {
        configs,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} (${configs.length} configurations)`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:sync-configs', 'pipeline:error', msg, err);
    }
  }

  /**
   * An orchestrator for one run, or one check, with the steps the extension
   * can run. An Approval step can ask wherever there is a window to ask in;
   * for a check, that is all it needs to know.
   * @param run - The run it is built for; absent for a check
   * @param pipeline - The pipeline it checks or runs: the checkpoints its
   *   Rewind steps name are read from this machine first, for the check
   */
  private async buildOrchestrator(
    run?: RunWiring,
    pipeline?: Pick<PipelineDefinition, 'id' | 'steps'>,
  ): Promise<PipelineOrchestrator> {
    return (await this.buildRunParts(run, pipeline)).orchestrator;
  }

  /**
   * The orchestrator of {@link buildOrchestrator}, with the step executor it
   * runs and checks the steps with: an export reads each step's check from
   * it, where the step sits, as a run makes it before its first step. For a
   * dry run, the steps are registered as for a run, then turned into what
   * they would do by the dry-run applier.
   * @param elsewhere - Whether the steps are checked for a run of the file an
   *   export writes, which reads no `sandforge.anonymization.mode`
   */
  private async buildRunParts(
    run?: RunWiring,
    pipeline?: Pick<PipelineDefinition, 'id' | 'steps'>,
    elsewhere = false,
  ): Promise<{ orchestrator: PipelineOrchestrator; stepExecutor: StepExecutor }> {
    const { PipelineBuilder } = await import('../../modules/automation/PipelineBuilder.js');
    const { TriggerEngine } = await import('../../modules/automation/TriggerEngine.js');
    const { StepExecutor } = await import('../../modules/automation/StepExecutor.js');
    const { ConditionalRouter } = await import('../../modules/automation/ConditionalRouter.js');
    const { PipelineHistory } = await import('../../modules/automation/PipelineHistory.js');

    const stepExecutor = new StepExecutor();
    const wiring: RunWiring = run ?? { operationId: '', holdBudget: () => undefined };
    // A Delay waits as long as it is set to, up to 24 days, and does nothing
    // else: counted against `sandforge.pipeline.timeout`, five minutes unless
    // set and an hour at most, a Delay of ten minutes ran the run out of
    // time. The pipeline's own cancel still stops its wait.
    stepExecutor.wrapHandler(
      'delay',
      (delay) => (step, context) => this.untimed(() => delay(step, context), wiring),
    );
    /**
     * The runners the steps are registered with, and the dry run handed
     * them: the confirmation of a Rewind, the pipeline and the trigger are
     * the run's. Handed the runners as they came, a dry run of a confirmed
     * Rewind met no confirmation, and every one said it "cannot be dry-run
     * here", on the page as from the command line.
     */
    let registered: PipelineStepRunners | undefined;
    if (this.stepRunners) {
      const { runSync, seed, anonymize, verifyMasking, takeCheckpoint, rewind, backup } =
        this.stepRunners;
      const { simulateSync, previewSeed, previewMasking, estimateTake, previewRewind } =
        this.stepRunners;
      const checkpoints = await this.checkpointsOf(pipeline);
      const grants = this.rewindGrants();
      registered = {
        ...this.stepRunners,
        ...(pipeline?.id ? { pipelineId: pipeline.id } : {}),
        ...(wiring.triggeredBy ? { trigger: wiring.triggeredBy } : {}),
        rewindGrant: (pipelineId, step) => grants.verify(pipelineId, step),
        checkpointKept: (checkpointId) => checkpoints.get(checkpointId),
        ...(elsewhere ? { syncMode: undefined } : {}),
        ...(runSync
          ? {
              runSync: (config: SyncConfig, answer: GivenAnswer, signal?: AbortSignal) =>
                this.runSyncUntimed(runSync, config, answer, signal, wiring),
            }
          : {}),
        // Each of these has its own Stop and its own progress, as Sync's run
        // does: counted against the pipeline's budget, a seed, a masking run,
        // a take or a rewind longer than five minutes was stopped part way. A
        // backup is listed in Live Operations with its own Cancel too, and a
        // backup of a few large objects outlasts five minutes.
        backup: (request, signal) => this.untimed(() => backup(request, signal), wiring),
        ...(seed
          ? { seed: (request, signal) => this.untimed(() => seed(request, signal), wiring) }
          : {}),
        ...(anonymize
          ? {
              anonymize: (request, signal) =>
                this.untimed(() => anonymize(request, signal), wiring),
            }
          : {}),
        // A verification reads every record a masking wrote, up to a thousand
        // requests: a step that verifies is held as its masking is.
        ...(verifyMasking
          ? {
              verifyMasking: (request, signal) =>
                this.untimed(() => verifyMasking(request, signal), wiring),
            }
          : {}),
        ...(takeCheckpoint
          ? {
              takeCheckpoint: (request, signal) =>
                this.untimed(() => takeCheckpoint(request, signal), wiring),
            }
          : {}),
        ...(rewind
          ? { rewind: (request, signal) => this.untimed(() => rewind(request, signal), wiring) }
          : {}),
        // What a dry run reads in their place, held the same: a simulation of
        // a Sync reads every record its run would, and counted against the
        // budget, a dry run failed where its run would have gone through.
        ...(simulateSync
          ? {
              simulateSync: (config: SyncConfig, signal?: AbortSignal, answer?: GivenAnswer) =>
                this.untimed(() => simulateSync(config, signal, answer), wiring),
            }
          : {}),
        ...(previewSeed
          ? {
              previewSeed: (request, signal) =>
                this.untimed(() => previewSeed(request, signal), wiring),
            }
          : {}),
        ...(previewMasking
          ? {
              previewMasking: (request, signal) =>
                this.untimed(() => previewMasking(request, signal), wiring),
            }
          : {}),
        ...(estimateTake
          ? {
              estimateTake: (request, signal) =>
                this.untimed(() => estimateTake(request, signal), wiring),
            }
          : {}),
        ...(previewRewind
          ? {
              previewRewind: (request, signal) =>
                this.untimed(() => previewRewind(request, signal), wiring),
            }
          : {}),
        ...(this.approvals().canAsk
          ? {
              askApproval: (ask: ApprovalAsk, signal?: AbortSignal) =>
                this.askApproval(ask, signal, wiring),
            }
          : {}),
      };
      registerPipelineSteps(stepExecutor, registered);
    }
    if (wiring.dryRun) {
      // Checked by the caller before the run is held: a dry run with no way
      // to make it is refused, never run for real in its place.
      if (!this.dryRunApplier || !registered) throw new Error(DRY_RUN_UNAVAILABLE);
      await this.dryRunApplier(stepExecutor, registered);
    }

    if (!this.deps.services) {
      throw new Error(
        'AutomationHandler: composition-root services not injected. Wire ExtensionHandlersDeps.services in extension.ts.',
      );
    }
    const orchestrator = this.deps.services.automationOrchestrator({
      builder: new PipelineBuilder(),
      triggerEngine: new TriggerEngine(),
      stepExecutor,
      conditionalRouter: new ConditionalRouter(),
      history: new PipelineHistory(),
      services: this.deps.services,
    });
    return { orchestrator, stepExecutor };
  }

  /**
   * Run a pipeline and write it to the history, however it was started: from
   * the page, or by a trigger. The caller holds the pipeline for the run.
   *
   * The run is announced on the `operation:*` messages every panel receives,
   * with each step on `pipeline:step`, and registered for a cancel from Live
   * Operations.
   *
   * @param operationId - The run's operation id: the page's request id, or a
   *   trigger's (see `TRIGGERED_RUN_PREFIX`).
   * @param options - `dryRun`: the steps that write say what they would do,
   *   and the run is not written to the history.
   * @returns The run as it ended — failed when it ran out of time.
   */
  private async runPipeline(
    pipeline: PipelineDefinition,
    variables: Record<string, string>,
    triggeredBy: TriggerType,
    operationId: string,
    options: { dryRun?: boolean } = {},
  ): Promise<PipelineRun> {
    const dryRun = options.dryRun === true;
    const failure: OperationFailureContext = {
      module: 'automation',
      operation: 'pipeline:execute',
    };
    // The run's time budget (see below), which an Approval step holds while
    // it waits.
    const pipelineTimeout =
      this.deps.services?.getSandforgeSetting?.('pipeline.timeout', 300_000) ?? 300_000;
    const stop = new AbortController();
    let outOfTime = false;
    const budget = runBudget(pipelineTimeout, () => {
      outOfTime = true;
      stop.abort();
    });
    const orchestrator = await this.buildOrchestrator(
      {
        operationId,
        holdBudget: (held) => (held ? budget.hold() : budget.resume()),
        triggeredBy,
        ...(dryRun ? { dryRun: true } : {}),
      },
      pipeline,
    );

    this.deps.infraServices?.performanceTracker?.start(operationId, 'automation');
    const description = `${dryRun ? 'Pipeline simulation' : 'Pipeline'}: ${pipeline.name}`;
    sendOperationStarted(this.deps, operationId, 'automation', description);
    // Listed in Live Operations as it starts; registered in the registry, where
    // its Cancel reaches it, below, before anything is awaited.
    const live = listLive(
      this.liveTracker,
      operationId,
      'automation',
      description,
      pipeline.steps.length,
    );

    /**
     * A step as the run's reader is told of it. One the time budget stopped
     * failed, with its run: nobody stopped it, and it did not do its work in
     * the time it was given.
     */
    const asEnded = (step: PipelineStepResult): PipelineStepResult =>
      outOfTime && step.status === 'stopped' ? { ...step, status: 'failed' } : step;

    const stepCompletedListener = (_event: unknown, data: unknown): void => {
      const stepData = data as {
        runId: string;
        stepResult: { stepName: string; status: string };
      };
      const activeRuns = orchestrator.getActiveRuns();
      const totalSteps = pipeline.steps.length;
      const completedSteps = activeRuns[0]?.stepResults.length ?? 0;
      const percentage = Math.round((completedSteps / totalSteps) * 100);
      const step = `Step: ${stepData.stepResult.stepName} (${stepData.stepResult.status})`;
      sendOperationProgress(this.deps, operationId, percentage, completedSteps, totalSteps, step);
      live.progress(percentage, completedSteps, totalSteps, step);
    };
    // Each step as it starts and as it ends, for the page's execution view,
    // which otherwise showed every step pending until the run was over.
    const stepStartedListener = (_event: unknown, data: unknown): void => {
      const { stepId } = data as { stepId: string };
      this.postStepUpdate({ operationId, stepId, status: 'running' });
    };
    const stepEndedListener = (_event: unknown, data: unknown): void => {
      const stepResult = asEnded((data as { stepResult: PipelineStepResult }).stepResult);
      this.postStepUpdate({
        operationId,
        stepId: stepResult.stepId,
        status:
          stepResult.status === 'failed' ||
          stepResult.status === 'skipped' ||
          stepResult.status === 'stopped'
            ? stepResult.status
            : 'completed',
        ...(stepResult.duration !== undefined ? { duration: stepResult.duration } : {}),
        ...(stepResult.summary !== undefined ? { summary: stepResult.summary } : {}),
        ...(stepResult.error !== undefined ? { error: stepResult.error } : {}),
      });
    };
    orchestrator.on('stepCompleted', stepCompletedListener);
    orchestrator.on('stepStarted', stepStartedListener);
    orchestrator.on('stepCompleted', stepEndedListener);
    orchestrator.on('stepSkipped', stepEndedListener);

    // `sandforge.pipeline.timeout` (manifest default 300 000 ms) bounds the
    // wall-clock duration of a pipeline run. When the budget is spent its
    // signal stops the run where it is — the step in progress included, and
    // no step after it starts — and the run comes back to be answered and
    // recorded like any other. It used to be dropped instead: the handler
    // gave up on it with a TimeoutError, so the run reached neither History
    // nor the page, which went on waiting for an answer until its own limit.
    //
    // The time an Approval step waits for a person is not counted: that wait
    // has its own bound, the step's, of up to a day. Counted against the
    // budget, an Approval left an hour to be answered was stopped at five
    // minutes, as a run out of time. Nor is a Sync step's run, which has its
    // own Pause, Cancel and progress: see `runSyncUntimed`.
    //
    // The same signal is the one a cancel aborts: the run is registered with
    // it and listed in Live Operations, so `execution:abort` from the page, or
    // Cancel in Live Operations, stops the run through the orchestrator's
    // abort path — a run a schedule started, which no page shows, included.
    budget.start();
    let settleRegistered: (error?: Error) => void = () => {};
    this.deps.infraServices?.backgroundRegistry?.register(
      operationId,
      'automation',
      description,
      new Promise<void>((resolve, reject) => {
        settleRegistered = (error) => (error ? reject(error) : resolve());
      }),
      stop,
    );
    let run: PipelineRun;
    try {
      run = await orchestrator.execute(pipeline, variables, triggeredBy, stop.signal);
    } catch (err: unknown) {
      // Live Operations would otherwise list the run as running for good.
      settleRegistered(new Error(extractErrorMessage(err)));
      live.fail(extractErrorMessage(err));
      throw err;
    } finally {
      budget.end();
      // Release the event-emitter listeners so the closures don't pin the
      // orchestrator + pipeline graph in memory after execution.
      orchestrator.off?.('stepCompleted', stepCompletedListener);
      orchestrator.off?.('stepStarted', stepStartedListener);
      orchestrator.off?.('stepCompleted', stepEndedListener);
      orchestrator.off?.('stepSkipped', stepEndedListener);
    }
    // The orchestrator reports a run its signal stopped as cancelled. One the
    // budget stopped did not finish in the time it was given, which is a
    // failure the reader has to see; one a cancel stopped is cancelled. A
    // run that ended as the budget ran out keeps its own status.
    const ranOutOfTime = outOfTime && run.status === 'cancelled';
    const result: PipelineRun = ranOutOfTime
      ? {
          ...run,
          status: 'failed',
          error: `Pipeline ran out of time: sandforge.pipeline.timeout stopped it after ${pipelineTimeout} ms.`,
          stepResults: run.stepResults.map(asEnded),
        }
      : run;
    settleRegistered(
      result.status === 'failed' ? new Error(result.error ?? 'Pipeline failed') : undefined,
    );
    if (result.status === 'failed') live.fail(result.error ?? 'Pipeline failed');
    else if (result.status === 'cancelled') live.cancel();
    else if (result.status === 'completed_with_warnings') live.partial();
    else live.complete();

    this.deps.infraServices?.performanceTracker?.complete(operationId);
    // A dry run did nothing a later reader of History should take for a run.
    if (!dryRun) this.recordRun(result, pipeline);

    if (result.status === 'failed') {
      sendOperationFailed(this.deps, operationId, result.error ?? 'Pipeline failed', ranOutOfTime, {
        context: failure,
      });
    } else {
      sendOperationCompleted(this.deps, operationId, {
        status: result.status,
        stepResults: result.stepResults.length,
      });
    }
    return result;
  }

  /** Post one step's status to the page (see {@link PipelineStepUpdate}). */
  private postStepUpdate(payload: PipelineStepUpdate['payload']): void {
    const update: BaseMessage & { payload: PipelineStepUpdate['payload'] } = {
      id: this.deps.nextId(),
      type: 'pipeline:step',
      timestamp: Date.now(),
      payload,
    };
    this.deps.broker.postToWebview(update);
  }

  /**
   * Write a finished run to the history, with the definition that ran: a save
   * overwrites a pipeline under its own id, so the snapshot is the only record
   * of what the run walked.
   *
   * The `PipelineHistory` module the orchestrator records into is built per
   * run and keeps its entries in memory, so it is gone with the run: this is
   * the only place a run outlives the run itself.
   *
   * @param run - The run as the orchestrator resolved it.
   * @param pipeline - The definition the run walked.
   */
  private recordRun(run: PipelineRun, pipeline: PipelineDefinition): void {
    this.writeHistory(
      {
        runId: run.id,
        pipelineId: run.pipelineId,
        pipelineName: run.pipelineName,
        status: run.status,
        triggeredBy: run.triggeredBy,
        startTime: run.startTime,
        duration: run.duration ?? 0,
        // The steps that ran. A step the run passed over — its condition did
        // not hold, a route jumped it, a Condition held it back — has a
        // result too, and the History tab says how many steps ran.
        stepCount: run.stepResults.filter((step) => step.status !== 'skipped').length,
        errorCount: run.stepResults.filter((step) => step.status === 'failed').length,
        // What each step did, or why it failed, in the order the run took
        // them: a backup's records, a comparison's differences, a refusal.
        steps: run.stepResults.map(historyStep),
      },
      { pipeline },
    );
  }

  /**
   * Write a start a trigger owed and did not make to the history, where the
   * runs are. The same run id overwrites: the starts a busy pipeline holds up
   * are gathered into one entry, updated at each.
   */
  private recordEntry(entry: PipelineHistoryEntry): void {
    this.writeHistory(entry);
  }

  /**
   * Write one entry of the 'pipeline-history' category `pipeline:history`
   * reads, then drop the oldest past {@link HISTORY_LIMIT}.
   *
   * A storage failure is logged rather than raised: the run is over, and its
   * result is on its way to whoever waits for it.
   */
  private writeHistory(entry: PipelineHistoryEntry, extra: Record<string, unknown> = {}): void {
    try {
      const startedAt = new Date(entry.startTime).getTime();
      this.deps.configStore.set(
        `pipeline:history:${entry.runId}`,
        {
          ...entry,
          // `pipeline:history` sorts on this; `startTime` is an ISO string.
          timestamp: Number.isNaN(startedAt) ? Date.now() : startedAt,
          ...extra,
        },
        'pipeline-history',
      );
      this.trimHistory();
    } catch (err: unknown) {
      this.deps.log(`[ERR] pipeline history write: ${extractErrorMessage(err)}`);
    }
  }

  /** Delete the oldest entries above {@link HISTORY_LIMIT}. */
  private trimHistory(): void {
    const entries = Object.entries(this.deps.configStore.getByCategory('pipeline-history'));
    if (entries.length <= HISTORY_LIMIT) return;

    const oldestFirst = entries
      .map(([key, value]) => {
        const stamp = (value as Record<string, unknown>)['timestamp'];
        return { key, timestamp: typeof stamp === 'number' ? stamp : 0 };
      })
      .sort((a, b) => a.timestamp - b.timestamp);

    for (const { key } of oldestFirst.slice(0, entries.length - HISTORY_LIMIT)) {
      this.deps.configStore.delete(key);
    }
  }

  /**
   * What an export of `pipeline` reads, from the registry, the stores and the
   * settings of this window: the same for the export and for the digest a
   * hand-over is compared with.
   */
  private exportInput(pipeline: PipelineDefinition, sandforgeVersion: string): PipelineExportInput {
    const store = this.deps.configStore;
    const services = this.deps.services;
    return {
      pipeline,
      org: (orgId) => this.deps.orgManager.getOrg(orgId) as ExportedOrgSource | undefined,
      syncConfig: (configId) => new SyncConfigStore(store).load(configId),
      seedTemplate: (templateId) => new SeedTemplateStore(store).load(templateId),
      maskingTemplate: (templateId) => new AnonymizationTemplateStore(store).load(templateId),
      setting: <T>(key: string, fallback: T): T =>
        services?.getSandforgeSetting ? services.getSandforgeSetting<T>(key, fallback) : fallback,
      sandforgeVersion,
      exportedAt: new Date().toISOString(),
      machineTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      now: Date.now(),
    };
  }

  /**
   * Each saved pipeline whose schedule was handed over at an export, with
   * whether an export now writes the digest it was handed over with: a save,
   * a setting or an org changed since makes the file exported then lack it.
   */
  private outsideStatuses(saved: readonly unknown[]): PipelineOutsideStatus[] {
    const statuses: PipelineOutsideStatus[] = [];
    for (const value of saved) {
      const parsed = savedPipelineSchema.safeParse(value);
      if (!parsed.success || parsed.data.runsOutside === undefined) continue;
      const pipeline = parsed.data as unknown as PipelineDefinition;
      try {
        // The digest does not cover the release that writes the file.
        const digest = pipelineExportDigest(this.exportInput(pipeline, '0.0.0'));
        statuses.push({
          pipelineId: pipeline.id,
          matches: digest === parsed.data.runsOutside.digest,
          ...(digest !== undefined ? { digest } : {}),
        });
      } catch (err: unknown) {
        this.deps.log(
          `[WARN] pipeline "${pipeline.name}": whether its exported file is up to date was not ` +
            `read: ${extractErrorMessage(err)}`,
        );
        statuses.push({ pipelineId: pipeline.id, matches: false });
      }
    }
    return statuses;
  }

  /**
   * Export a saved pipeline, as saved: its file, what each step, org and
   * variable does where VS Code is not, and its launchers. Each step is
   * checked where it sits, as the editor checks it before a run; nothing is
   * written, and no org is asked anything.
   *
   * @param savedAs - The name its file was saved under, which its launchers run.
   */
  async exportPipeline(pipelineId: string, savedAs?: string): Promise<PipelineExportOutcome> {
    const saved = this.savedPipeline(pipelineId);
    if (!saved) {
      return {
        exported: false,
        pipelineId,
        code: 'NOT_SAVED',
        message:
          'No pipeline is saved under this id: save the pipeline, then export it. An export ' +
          'takes the pipeline as saved.',
      };
    }
    const sandforgeVersion =
      this.sandforgeVersion ?? this.deps.infraServices?.checkpointFiles?.sandforgeVersion;
    if (sandforgeVersion === undefined) {
      return {
        exported: false,
        pipelineId,
        code: 'VERSION_UNKNOWN',
        message:
          'This SandForge does not say which release it is, which the file and its launchers ' +
          'name: nothing was exported.',
      };
    }
    const { stepExecutor, orchestrator } = await this.buildRunParts(undefined, saved, true);
    const declared = new Set((saved.variables ?? []).map((variable) => variable.name));
    return buildPipelineExport({
      ...this.exportInput(saved, sandforgeVersion),
      stepRefusal: (step, index) =>
        stepExecutor.check(step, { steps: saved.steps, index, declared }),
      problems: orchestrator.check(saved),
      ...(savedAs !== undefined ? { savedAs } : {}),
      // The command line checks a file through its export on the machine it runs on.
      checkedWhereItRuns: this.deps.services?.runsFrom === 'commandLine',
    });
  }

  /** `pipeline:export`: the saved pipeline exported, or why it was not (see {@link exportPipeline}). */
  private async handlePipelineExport(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(pipelineExportPayloadSchema, msg, 'pipeline:error', this.deps);
    if (!parsed) return;
    try {
      const outcome = await this.exportPipeline(parsed.pipelineId, parsed.savedAs);
      const response = buildResponse(this.deps, msg, 'pipeline:export:response', outcome);
      this.deps.broker.postToWebview(response);
      this.deps.log(
        `[TX] ${response.type} ${outcome.exported ? `exported ${outcome.fileName}` : `refused ${outcome.code}`}`,
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:export', 'pipeline:error', msg, err);
    }
  }

  private handlePipelineTemplates(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const response = buildResponse(this.deps, msg, 'pipeline:templates:response', {
      templates: PIPELINE_TEMPLATES,
    });
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] pipeline:templates:response`);
  }

  /**
   * Handle pipeline:list -- load saved pipelines from ConfigStore.
   * Retrieves all entries in the 'pipelines' category, and what each of their
   * schedule and sandbox refresh triggers will do: its next start, or why it
   * starts nothing.
   */
  private async handlePipelineList(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const savedEntries = this.deps.configStore.getByCategory('pipelines');
      const pipelines = Object.entries(savedEntries).map(([key, value]) => ({
        key,
        ...(value as Record<string, unknown>),
      }));
      const triggers = await this.triggerScheduler().statuses();
      await this.revokeVoidGrants();
      const outside = this.outsideStatuses(Object.values(savedEntries));
      const response = buildResponse(this.deps, msg, 'pipeline:list:response', {
        pipelines,
        triggers,
        ...(outside.length > 0 ? { outside } : {}),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] pipeline:list:response (${pipelines.length} pipelines)`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:list', 'pipeline:error', msg, err);
    }
  }

  /**
   * The runs the command line made of the pipelines on this machine
   * (`sandforge pipeline run`), each marked `ranFrom: 'commandLine'`. None
   * when they cannot be read: the editor's own history is still listed, and
   * the log says why.
   */
  private commandLineRuns(): Array<Record<string, unknown>> {
    try {
      this.commandLineHistory ??= cliRunHistory(this.pipelinesRoot(), this.deps.log);
      return this.commandLineHistory.read() as unknown as Array<Record<string, unknown>>;
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] the pipeline runs of the command line are not listed: ${extractErrorMessage(err)}`,
      );
      return [];
    }
  }

  /**
   * Handle pipeline:history -- load execution history from ConfigStore.
   * Retrieves all entries in the 'pipeline-history' category, with the runs
   * the command line made on this machine beside them, sorted by timestamp
   * descending.
   */
  private handlePipelineHistory(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const historyEntries = this.deps.configStore.getByCategory('pipeline-history');
      // A stored entry also carries the definition the run walked. Nothing in
      // the History tab reads it, and a pipeline variable can hold a secret
      // default value, so the snapshot stays in extension storage rather than
      // crossing the bridge on every visit to the tab.
      const rawHistory: Array<Record<string, unknown>> = [
        ...Object.values(historyEntries).map((value) => {
          const entry = { ...(value as Record<string, unknown>) };
          delete entry['pipeline'];
          return entry;
        }),
        ...this.commandLineRuns(),
      ];
      const history = rawHistory.sort((a, b) => {
        const tsA = typeof a['timestamp'] === 'number' ? a['timestamp'] : 0;
        const tsB = typeof b['timestamp'] === 'number' ? b['timestamp'] : 0;
        return (tsB as number) - (tsA as number);
      });
      const response = buildResponse(this.deps, msg, 'pipeline:history:response', { history });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] pipeline:history:response (${history.length} entries)`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:history', 'pipeline:error', msg, err);
    }
  }

  /**
   * Handle pipeline:save -- persist a pipeline configuration to ConfigStore.
   * Stores under 'pipeline:saved:{id}' with 'pipelines' category.
   */
  private handlePipelineSave(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const parsed = validatePayload(pipelineSavePayloadSchema, msg, 'pipeline:error', this.deps);
      if (!parsed) return;
      const payload = parsed;
      // A hand-over the triggers could not read would leave the pipeline out
      // of its triggers, said in the log alone: refused here, nothing saved.
      const outside = payload.config['runsOutside'];
      if (outside !== undefined) {
        const read = pipelineRunsOutsideSchema.safeParse(outside);
        if (!read.success) {
          sendHandlerError(
            this.deps,
            'pipeline:save',
            'pipeline:error',
            msg,
            new Error(`The pipeline was not saved: runsOutside.${payloadIssues(read.error)}`),
            {
              code: 'INVALID_PAYLOAD',
              retryable: false,
              extraPayload: {
                issues: payloadIssueList(read.error).map(({ path, message }) => ({
                  path: path === '' ? 'runsOutside' : `runsOutside.${path}`,
                  message,
                })),
              },
            },
          );
          return;
        }
      }
      const pipelineId = payload.id || crypto.randomUUID();
      const storageKey = `pipeline:saved:${pipelineId}`;
      this.deps.configStore.set(
        storageKey,
        {
          ...payload.config,
          id: pipelineId,
          savedAt: new Date().toISOString(),
        },
        'pipelines',
      );
      // A confirmation stands for the configuration it was given for, as
      // saved: a save that changes what a Rewind step does takes it back,
      // and saving the old configuration again does not bring it back.
      const steps = Array.isArray(payload.config['steps'])
        ? (payload.config['steps'] as SavedSteps)
        : [];
      const revoked = this.rewindGrants().revokeChanged(
        pipelineId,
        steps.map((step) => ({
          ...(typeof step.id === 'string' ? { id: step.id } : {}),
          ...(step.type === 'rewind' ? { type: 'rewind' as const } : {}),
          config:
            typeof step.config === 'object' && step.config !== null
              ? (step.config as Record<string, unknown>)
              : {},
        })),
      );
      for (const stepId of revoked) {
        this.deps.log(
          `[INFO] pipeline:save ${pipelineId}: the confirmation of Rewind step ${stepId} was ` +
            'taken back, since the save changed what it does',
        );
      }
      // Its schedule is planned now, not at the next look a minute away: a
      // start due in the meantime would otherwise be made late.
      void this.scheduler?.reload();
      const response = buildResponse(this.deps, msg, 'pipeline:save:response', {
        success: true,
        id: pipelineId,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] pipeline:save:response id=${pipelineId}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:save', 'pipeline:error', msg, err);
    }
  }

  /**
   * Handle pipeline:delete -- remove a saved pipeline from ConfigStore.
   *
   * Refused while a run holds the pipeline, one from the page or one a
   * trigger started, in this window or another: the run goes on with the
   * definition it was given, and a Rewind step further on would then be
   * refused part way through, its pipeline no longer saved. The pipeline is
   * held while it is deleted, so no trigger starts it meanwhile.
   *
   * The confirmations of its Rewind steps are taken back now, not at the next
   * list: the page still holds the pipeline, and a Save writes it back under
   * the same id, unconfirmed. Its schedules are looked at again at once. Its
   * runs stay in the history, where they are read as runs that happened.
   */
  private handlePipelineDelete(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const parsed = validatePayload(pipelineDeletePayloadSchema, msg, 'pipeline:error', this.deps);
      if (!parsed) return;
      const { id } = parsed;
      const hold = this.claims.hold(id, {
        startedAt: new Date().toISOString(),
        triggeredBy: 'manual',
      });
      if ('busy' in hold) {
        const saved = this.deps.configStore.get<{ name?: unknown }>(`pipeline:saved:${id}`);
        const name = typeof saved?.name === 'string' ? saved.name : id;
        sendHandlerError(
          this.deps,
          'pipeline:delete',
          'pipeline:error',
          msg,
          new Error(
            `Pipeline "${name}" is running: the run started ${STARTED_BY[hold.busy.triggeredBy]} ` +
              `at ${hold.busy.startedAt} has not ended. Delete it once that run has ended.`,
          ),
          { code: 'PIPELINE_RUNNING', retryable: true },
        );
        return;
      }
      let deleted: boolean;
      try {
        deleted = this.deps.configStore.delete(`pipeline:saved:${id}`);
        const revoked = this.rewindGrants().revokePipeline(id);
        if (revoked.length > 0) {
          this.deps.log(
            `[INFO] pipeline:delete ${id}: the confirmations of Rewind steps ` +
              `${revoked.join(', ')} were taken back`,
          );
        }
      } finally {
        hold.release();
      }
      void this.scheduler?.reload();
      const response = buildResponse(this.deps, msg, 'pipeline:delete:response', { id, deleted });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] pipeline:delete:response id=${id} deleted=${deleted}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'pipeline:delete', 'pipeline:error', msg, err);
    }
  }

  private handleMarketplaceList(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      if (!this.pipelineMarketplace) {
        throw new Error('Pipeline Marketplace not available.');
      }
      const payload = validatePayload(
        marketplaceListPayloadSchema,
        msg,
        'pipeline:error',
        this.deps,
      );
      if (payload === null) return;
      let templates;
      if (payload?.query) {
        templates = this.pipelineMarketplace.search(payload.query);
      } else if (payload?.category) {
        templates = this.pipelineMarketplace.getByCategory(payload.category);
      } else {
        templates = this.pipelineMarketplace.getTemplates();
      }
      // The steps travel with each card, as their checks read them, so the
      // page can say before Install which of them would not run: read for
      // its step types alone, a card whose Pre-check named a check SandForge
      // does not have was offered as one that runs.
      const response = buildResponse(this.deps, msg, 'marketplace:list:response', {
        success: true,
        templates: templates.map((t: PipelineTemplate) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          category: t.category,
          author: 'SandForge',
          stepTypes: t.steps.map((step) => step.type),
          steps: t.steps.map((step) => ({
            name: step.name,
            type: step.type,
            config: step.config,
            ...(step.condition ? { condition: step.condition } : {}),
          })),
        })),
      });
      this.deps.broker.postToWebview(response);
    } catch (err: unknown) {
      this.deps.log(`[ERR] marketplace:list: ${extractErrorMessage(err)}`);
      const errResp = buildResponse(this.deps, msg, 'marketplace:list:response', {
        success: false,
        error: extractErrorMessage(err),
      });
      this.deps.broker.postToWebview(errResp);
    }
  }

  private handleMarketplaceInstall(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      marketplaceInstallPayloadSchema,
      msg,
      'pipeline:error',
      this.deps,
    );
    if (!parsed) return;
    const { templateId } = parsed;
    try {
      if (!this.pipelineMarketplace) {
        throw new Error('Pipeline Marketplace not available.');
      }
      const template = this.pipelineMarketplace.getById(templateId);
      if (!template) {
        throw new Error(`Template "${templateId}" not found.`);
      }
      const exported = this.pipelineMarketplace.exportTemplate(templateId);
      let pipeline: Record<string, unknown>;
      try {
        pipeline = JSON.parse(exported) as Record<string, unknown>;
      } catch {
        throw new Error(`Template "${templateId}" contains invalid JSON.`);
      }
      // A pipeline installed arrives unconfirmed: nothing a template carries
      // is a confirmation, and one kept here under the id it names is taken
      // back before the page can save over it.
      const installedId = pipeline['id'];
      if (typeof installedId === 'string' && installedId !== '') {
        this.rewindGrants().revokePipeline(installedId);
      }
      const response = buildResponse(this.deps, msg, 'marketplace:install:response', {
        success: true,
        pipeline,
      });
      this.deps.broker.postToWebview(response);
    } catch (err: unknown) {
      this.deps.log(`[ERR] marketplace:install: ${extractErrorMessage(err)}`);
      const errResp = buildResponse(this.deps, msg, 'marketplace:install:response', {
        success: false,
        error: extractErrorMessage(err),
      });
      this.deps.broker.postToWebview(errResp);
    }
  }
}
